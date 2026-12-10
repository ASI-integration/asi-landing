/**
 * Public onboarding policy. Pure decision seam, no model calls or persistence.
 * All counters and reservations must come from the trusted server, not a browser
 * or an LLM. A durable, atomic spend gate must execute the reservation before TTS.
 */
export const PUBLIC_ONBOARDING_DEFAULTS = {
  demonstrationSeconds: 60,
  anonymousActiveSeconds: 900,
  noProgressTurns: 3,
  extensionSeconds: 60,
} as const;

export const PUBLIC_PROFILE_FIELDS = [
  'business_stage', 'business_type', 'city_or_area', 'object_count',
  'object_type', 'booking_channels', 'checkin_process', 'service_process',
  'business_problem', 'automation_goal',
] as const;
export type PublicProfileField = typeof PUBLIC_PROFILE_FIELDS[number];
export type PublicProfile = Partial<Record<PublicProfileField, string>>;
export type TurnAssessment = {
  kind: 'profile_progress' | 'product_question' | 'trust_question' | 'general' | 'repeat' | 'unknown' | 'finished' | 'declined';
  /** Number of new or meaningfully corrected, validated fields actually applied.
   * Calculated by server after evidence review; never taken from model output. */
  appliedFieldCount: number;
  /** Server-verified distinct, relevant question, not a rephrased repeat. */
  newRelevantQuestion: boolean;
};
export type OnboardingState = {
  activeSeconds: number;
  nonproductiveSeconds: number;
  consecutiveNoProgress: number;
  grantedActiveSeconds: number;
  assessment: TurnAssessment;
};
export type SpendSnapshot = {
  /** All values integer micro-units of the same configured accounting currency. */
  sessionAvailable: number;
  dailyAvailable: number;
  proposedMaximumCost: number;
  healthy: boolean;
  enabled: boolean;
};
export type Decision = {
  action: 'continue' | 'redirect' | 'show_catalog' | 'offer_registration' | 'text_only';
  reason: string;
  grantedActiveSeconds: number;
  mayRequestReservation: boolean;
};
const validCounter = (n: number) => Number.isSafeInteger(n) && n >= 0;
const validSpend = (b: SpendSnapshot | null | undefined) =>
  Boolean(b?.healthy === true && b.enabled === true &&
    validCounter(b.sessionAvailable) && validCounter(b.dailyAvailable) &&
    validCounter(b.proposedMaximumCost) && b.proposedMaximumCost > 0 &&
    b.proposedMaximumCost <= Math.min(b.sessionAvailable, b.dailyAvailable));

export function decidePublicOnboarding(
  state: OnboardingState,
  spend: SpendSnapshot | null | undefined,
): Decision {
  const d = PUBLIC_ONBOARDING_DEFAULTS;
  const grant = state.grantedActiveSeconds;
  const result = (action: Decision['action'], reason: string, nextGrant = grant, mayRequestReservation = false): Decision =>
    ({ action, reason, grantedActiveSeconds: nextGrant, mayRequestReservation });
  if (![state.activeSeconds, state.nonproductiveSeconds, state.consecutiveNoProgress, grant,
    state.assessment.appliedFieldCount].every(validCounter) ||
      state.nonproductiveSeconds > state.activeSeconds ||
      grant < d.demonstrationSeconds || grant > d.anonymousActiveSeconds ||
      state.assessment.appliedFieldCount > PUBLIC_PROFILE_FIELDS.length) {
    return result('text_only', 'invalid_server_state', d.demonstrationSeconds);
  }
  if (state.assessment.kind === 'finished' || state.assessment.kind === 'declined')
    return result('show_catalog', 'user_finished');
  if (state.activeSeconds >= d.anonymousActiveSeconds)
    return result('offer_registration', 'anonymous_safety_ceiling');
  const productive = (state.assessment.kind === 'profile_progress' && state.assessment.appliedFieldCount > 0) ||
    ((state.assessment.kind === 'product_question' || state.assessment.kind === 'trust_question') &&
      state.assessment.newRelevantQuestion === true);
  if (!productive && (state.nonproductiveSeconds >= d.demonstrationSeconds || state.activeSeconds >= grant))
    return result('show_catalog', 'demonstration_complete');
  // Semantic assessment can request extra time, never extra money.
  if (!validSpend(spend)) return result('text_only', 'spend_gate_unavailable_or_exhausted');
  if (!productive && state.consecutiveNoProgress >= d.noProgressTurns)
    return result('redirect', 'no_progress', grant, true);
  if (productive && state.activeSeconds >= grant - 15) {
    return result('continue', 'productive_extension',
      Math.min(d.anonymousActiveSeconds, Math.max(grant, state.activeSeconds + d.extensionSeconds)), true);
  }
  return result('continue', productive ? 'productive' : 'demonstration', grant, true);
}
