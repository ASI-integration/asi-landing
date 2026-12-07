/**
 * RU commercial pilot lifecycle — pure domain machine (P0-01).
 *
 * Canonical commercial SSOT for asi-global.ru:
 *   application → setup → ready → pilot_active → pilot_completed
 *   → report_ready → continued | stopped
 *
 * Hard invariant: pilot_active requires readiness satisfied at start time.
 * Guest Autopilot Stripe TRIAL_DAYS is a different product — do not reuse it.
 */

export const RU_COMMERCIAL_PILOT_STATUSES = [
  'application',
  'setup',
  'ready',
  'pilot_active',
  'pilot_completed',
  'report_ready',
  'continued',
  'stopped',
] as const;

export type RuCommercialPilotStatus = (typeof RU_COMMERCIAL_PILOT_STATUSES)[number];

/** Free operational pilot length sold on RU site (calendar days, UTC). */
export const RU_COMMERCIAL_PILOT_DAYS = 14;

/** Explicit allow-list. Anything not listed is rejected. */
export const RU_COMMERCIAL_PILOT_ALLOWED_TRANSITIONS: Record<
  RuCommercialPilotStatus,
  RuCommercialPilotStatus[]
> = {
  application: ['setup'],
  setup: ['ready'],
  ready: ['pilot_active'],
  pilot_active: ['pilot_completed'],
  pilot_completed: ['report_ready'],
  report_ready: ['continued', 'stopped'],
  continued: [],
  stopped: [],
};

export type RuCommercialPilotTimestamps = {
  setupStartedAt: Date | null;
  readyAt: Date | null;
  pilotStartedAt: Date | null;
  pilotEndsAt: Date | null;
  pilotCompletedAt: Date | null;
  reportReadyAt: Date | null;
  continuationDecidedAt: Date | null;
};

export type RuCommercialPilotMetrics = {
  bookingRecordsCreated: number;
  guestConversationsCreated: number;
  guestUserTurns: number;
  guestAssistantTurns: number;
  guestOperatorTurns: number;
};

export type RuCommercialPilotReport = {
  version: 1;
  accountId: string;
  propertyId: string;
  windowStart: string;
  windowEnd: string;
  generatedAt: string;
  coverage: 'canonical_records_created_during_pilot';
  metrics: RuCommercialPilotMetrics;
};

export type RuCommercialPilotState = {
  accountId: string;
  propertyId: string;
  status: RuCommercialPilotStatus;
  timestamps: RuCommercialPilotTimestamps;
  report?: RuCommercialPilotReport;
};

export type RuCommercialPilotTransitionResult =
  | { ok: true; state: RuCommercialPilotState; changed: boolean }
  | { ok: false; reason: string };

export function canTransition(
  from: RuCommercialPilotStatus,
  to: RuCommercialPilotStatus,
): boolean {
  return RU_COMMERCIAL_PILOT_ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export function derivePilotWindow(pilotStartedAt: Date): {
  pilotStartedAt: Date;
  pilotEndsAt: Date;
} {
  return {
    pilotStartedAt,
    pilotEndsAt: addUtcDays(pilotStartedAt, RU_COMMERCIAL_PILOT_DAYS),
  };
}

export function emptyTimestamps(): RuCommercialPilotTimestamps {
  return {
    setupStartedAt: null,
    readyAt: null,
    pilotStartedAt: null,
    pilotEndsAt: null,
    pilotCompletedAt: null,
    reportReadyAt: null,
    continuationDecidedAt: null,
  };
}

export function createApplicationState(
  accountId: string,
  propertyId: string,
): RuCommercialPilotState {
  return {
    accountId,
    propertyId,
    status: 'application',
    timestamps: emptyTimestamps(),
  };
}

export function applyBeginSetup(
  state: RuCommercialPilotState,
  now: Date,
): RuCommercialPilotTransitionResult {
  if (state.status === 'setup') {
    return { ok: true, state, changed: false };
  }
  if (state.status !== 'application') {
    if (
      RU_COMMERCIAL_PILOT_STATUSES.indexOf(state.status) >
      RU_COMMERCIAL_PILOT_STATUSES.indexOf('setup')
    ) {
      return { ok: true, state, changed: false };
    }
    return { ok: false, reason: `cannot begin setup from status "${state.status}"` };
  }
  return {
    ok: true,
    changed: true,
    state: {
      ...state,
      status: 'setup',
      timestamps: {
        ...state.timestamps,
        setupStartedAt: state.timestamps.setupStartedAt ?? now,
      },
    },
  };
}

/**
 * setup → ready only when external readiness evidence is satisfied.
 * Does not start the 14-day pilot clock.
 */
export function applyDeriveReady(
  state: RuCommercialPilotState,
  readinessSatisfied: boolean,
  now: Date,
): RuCommercialPilotTransitionResult {
  if (state.status === 'ready') {
    return { ok: true, state, changed: false };
  }
  if (
    RU_COMMERCIAL_PILOT_STATUSES.indexOf(state.status) >
    RU_COMMERCIAL_PILOT_STATUSES.indexOf('ready')
  ) {
    return { ok: true, state, changed: false };
  }
  if (state.status !== 'setup' && state.status !== 'application') {
    return { ok: false, reason: `cannot derive ready from status "${state.status}"` };
  }
  if (!readinessSatisfied) {
    return { ok: false, reason: 'readiness_not_satisfied' };
  }
  const withSetup =
    state.status === 'application'
      ? applyBeginSetup(state, now)
      : ({ ok: true as const, changed: false, state });
  if (!withSetup.ok) return withSetup;
  const base = withSetup.state;
  return {
    ok: true,
    changed: true,
    state: {
      ...base,
      status: 'ready',
      timestamps: {
        ...base.timestamps,
        setupStartedAt: base.timestamps.setupStartedAt ?? now,
        readyAt: now,
      },
    },
  };
}

/**
 * ready → pilot_active. Requires readiness still true.
 * Idempotent: already active returns original timestamps unchanged.
 */
export function applyStartPilot(
  state: RuCommercialPilotState,
  readinessSatisfied: boolean,
  now: Date,
): RuCommercialPilotTransitionResult {
  if (state.status === 'pilot_active') {
    return { ok: true, state, changed: false };
  }
  if (state.status === 'pilot_completed' || state.status === 'report_ready' || state.status === 'continued' || state.status === 'stopped') {
    return { ok: false, reason: `cannot restart pilot from status "${state.status}"` };
  }
  if (state.status === 'application' || state.status === 'setup') {
    return { ok: false, reason: 'cannot_start_pilot_before_ready' };
  }
  if (state.status !== 'ready') {
    return { ok: false, reason: `cannot start pilot from status "${state.status}"` };
  }
  if (!readinessSatisfied) {
    return { ok: false, reason: 'readiness_not_satisfied' };
  }
  const window = derivePilotWindow(now);
  return {
    ok: true,
    changed: true,
    state: {
      ...state,
      status: 'pilot_active',
      timestamps: {
        ...state.timestamps,
        pilotStartedAt: window.pilotStartedAt,
        pilotEndsAt: window.pilotEndsAt,
      },
    },
  };
}

/**
 * pilot_active → pilot_completed when now >= pilot_ends_at.
 * Never charges, never enables payment, never moves to continued.
 */
export function applyCompletePilot(
  state: RuCommercialPilotState,
  now: Date,
): RuCommercialPilotTransitionResult {
  if (state.status === 'pilot_completed') {
    return { ok: true, state, changed: false };
  }
  if (
    state.status === 'report_ready' ||
    state.status === 'continued' ||
    state.status === 'stopped'
  ) {
    return { ok: true, state, changed: false };
  }
  if (state.status !== 'pilot_active') {
    return { ok: false, reason: `cannot complete pilot from status "${state.status}"` };
  }
  const endsAt = state.timestamps.pilotEndsAt;
  if (!endsAt) {
    return { ok: false, reason: 'pilot_ends_at_missing' };
  }
  if (now.getTime() < endsAt.getTime()) {
    return { ok: false, reason: 'pilot_not_yet_ended' };
  }
  return {
    ok: true,
    changed: true,
    state: {
      ...state,
      status: 'pilot_completed',
      timestamps: {
        ...state.timestamps,
        pilotCompletedAt: now,
      },
    },
  };
}


/** The canonical completed window is exactly 14 UTC days; no caller dates. */
export function completedPilotWindow(state: RuCommercialPilotState): { start: string; end: string } | null {
  const { readyAt, pilotStartedAt, pilotEndsAt, pilotCompletedAt } = state.timestamps;
  if (!readyAt || !pilotStartedAt || !pilotEndsAt || !pilotCompletedAt
      || ![readyAt,pilotStartedAt,pilotEndsAt,pilotCompletedAt].every(d => Number.isFinite(d.getTime()))
      || readyAt > pilotStartedAt || pilotCompletedAt < pilotEndsAt
      || derivePilotWindow(pilotStartedAt).pilotEndsAt.getTime() !== pilotEndsAt.getTime()) return null;
  return { start: pilotStartedAt.toISOString(), end: pilotEndsAt.toISOString() };
}

const REPORT_METRICS = ['bookingRecordsCreated','guestConversationsCreated','guestUserTurns','guestAssistantTurns','guestOperatorTurns'] as const;

function validMetrics(value: unknown): value is RuCommercialPilotMetrics {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return REPORT_METRICS.every(key => typeof row[key] === 'number' && Number.isSafeInteger(row[key]) && Number(row[key]) >= 0);
}

/** Persisted report must refer to the same account, property and exact window. */
export function isPilotReportForState(state: RuCommercialPilotState, value: unknown): value is RuCommercialPilotReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Partial<RuCommercialPilotReport>;
  const window = completedPilotWindow(state);
  const completed = state.timestamps.pilotCompletedAt;
  const reportAt = state.timestamps.reportReadyAt;
  return Boolean(window && completed && reportAt && r.version === 1
    && r.accountId === state.accountId && r.propertyId === state.propertyId
    && r.windowStart === window.start && r.windowEnd === window.end
    && r.generatedAt === reportAt.toISOString() && reportAt >= completed
    && r.coverage === 'canonical_records_created_during_pilot' && validMetrics(r.metrics));
}

export function applyReportReady(
  state: RuCommercialPilotState, metrics: RuCommercialPilotMetrics | null, now: Date,
): RuCommercialPilotTransitionResult {
  if (state.status === 'report_ready' || state.status === 'continued' || state.status === 'stopped') {
    return isPilotReportForState(state, state.report)
      ? { ok: true, state, changed: false } : { ok: false, reason: 'pilot_report_missing_or_invalid' };
  }
  if (state.status !== 'pilot_completed') return { ok: false, reason: 'pilot_not_completed' };
  const window = completedPilotWindow(state);
  const completed = state.timestamps.pilotCompletedAt;
  if (!window || !completed || !Number.isFinite(now.getTime()) || now < completed)
    return { ok: false, reason: 'pilot_window_invalid' };
  if (!validMetrics(metrics)) return { ok: false, reason: 'pilot_report_metrics_unavailable' };
  const report: RuCommercialPilotReport = {
    version: 1, accountId: state.accountId, propertyId: state.propertyId,
    windowStart: window.start, windowEnd: window.end, generatedAt: now.toISOString(),
    coverage: 'canonical_records_created_during_pilot',
    metrics: {
      bookingRecordsCreated: metrics.bookingRecordsCreated,
      guestConversationsCreated: metrics.guestConversationsCreated,
      guestUserTurns: metrics.guestUserTurns,
      guestAssistantTurns: metrics.guestAssistantTurns,
      guestOperatorTurns: metrics.guestOperatorTurns,
    },
  };
  return { ok: true, changed: true, state: { ...state, status: 'report_ready', report,
    timestamps: { ...state.timestamps, reportReadyAt: now } } };
}

/** A decision is not billing: never create payments or activate subscriptions here. */
export function applyContinuationDecision(
  state: RuCommercialPilotState, decision: 'continued' | 'stopped', entitlementVerified: boolean, now: Date,
): RuCommercialPilotTransitionResult {
  if (state.status === decision && isPilotReportForState(state, state.report)
      && state.timestamps.continuationDecidedAt) return { ok: true, state, changed: false };
  if (state.status !== 'report_ready') return { ok: false, reason: 'pilot_report_not_ready_or_decision_final' };
  const reportAt = state.timestamps.reportReadyAt;
  if (!isPilotReportForState(state, state.report) || !reportAt || !Number.isFinite(now.getTime()) || now < reportAt)
    return { ok: false, reason: 'pilot_report_missing_or_invalid' };
  if (decision === 'continued' && !entitlementVerified) return { ok: false, reason: 'continuation_entitlement_unverified' };
  return { ok: true, changed: true, state: { ...state, status: decision,
    timestamps: { ...state.timestamps, continuationDecidedAt: now } } };
}
