import { beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => {
  type Row = Record<string, unknown>;
  const state = {
    bookings: [] as Row[],
    alerts: [] as Row[],
    workerTasks: [] as Row[],
    cleaningTasks: [] as Row[],
    domainEvents: [] as Row[],
    duplicateRaceRow: null as Row | null,
  };

  class Query {
    private operation: 'select' | 'insert' | 'update' = 'select';
    private payload: Row | null = null;
    private filters: Array<(row: Row) => boolean> = [];
    private maxRows: number | null = null;

    constructor(private readonly table: string) {}
    select() { return this; }
    insert(payload: Row) { this.operation = 'insert'; this.payload = payload; return this; }
    update(payload: Row) { this.operation = 'update'; this.payload = payload; return this; }
    eq(column: string, value: unknown) { this.filters.push((row) => row[column] === value); return this; }
    in(column: string, values: unknown[]) { this.filters.push((row) => values.includes(row[column])); return this; }
    gte(column: string, value: unknown) { this.filters.push((row) => String(row[column] ?? '') >= String(value)); return this; }
    lte(column: string, value: unknown) { this.filters.push((row) => String(row[column] ?? '') <= String(value)); return this; }
    order() { return this; }
    limit(value: number) { this.maxRows = value; return this; }
    maybeSingle() { return this.execute(true); }
    single() { return this.execute(true); }
    then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
      return this.execute(false).then(resolve, reject);
    }

    private rows() {
      if (this.table === 'booking_ops_records') return state.bookings;
      if (this.table === 'booking_ops_worker_tasks') return state.workerTasks;
      if (this.table === 'booking_cleaning_tasks') return state.cleaningTasks;
      if (this.table === 'booking_ops_domain_events') return state.domainEvents;
      return state.alerts;
    }
    private matching() {
      const rows = this.rows().filter((row) => this.filters.every((filter) => filter(row)));
      return this.maxRows === null ? rows : rows.slice(0, this.maxRows);
    }
    private async execute(single: boolean) {
      if (this.operation === 'select') {
        const rows = this.matching();
        return { data: single ? rows[0] ?? null : rows.map((row) => ({ ...row })), error: null };
      }
      if (this.operation === 'update') {
        const rows = this.matching();
        for (const row of rows) {
          // Model g0_alert_revision for the alert updates used by these scenarios.
          if (this.table === 'booking_ops_alerts') {
            row.revision = Number(row.revision ?? 1) + 1;
            const changed = Object.entries(this.payload ?? {}).some(([key, value]) =>
              !['revision', 'updated_at', 'acknowledged_at', 'acknowledged_by'].includes(key)
              && JSON.stringify(row[key]) !== JSON.stringify(value));
            if (row.status === 'acknowledged' && (this.payload?.status ?? row.status) === 'acknowledged' && changed) {
              Object.assign(row, { status: 'open', acknowledged_at: null, acknowledged_by: null });
            }
          }
          Object.assign(row, this.payload);
        }
        return { data: single ? (rows[0] ? { ...rows[0] } : null) : rows.map((row) => ({ ...row })), error: null };
      }
      if (this.table === 'booking_ops_alerts' && state.duplicateRaceRow) {
        state.alerts.push({ ...state.duplicateRaceRow });
        state.duplicateRaceRow = null;
        return { data: null, error: { code: '23505', message: 'duplicate key' } };
      }
      const row = { ...this.payload };
      this.rows().push(row);
      return { data: single ? { ...row } : [{ ...row }], error: null };
    }
  }

  return {
    state,
    supabase: {
      from: (table: string) => new Query(table),
      async rpc(name: string, args: Row) {
        if (name !== 'g0_acknowledge_operator_alert') throw new Error('unexpected_test_rpc:' + name);
        const row = state.alerts.find(item => item.id === args.p_alert && item.account_id === args.p_account);
        const booking = state.bookings.find(item => item.id === row?.booking_id
          && item.account_id === args.p_account && item.property_id === row?.property_id);
        if (!row || !booking || args.p_actor !== 'operator-1') throw new Error('unexpected_test_scope');
        if (row.status !== 'open' || row.revision !== args.p_revision) {
          return { data: null, error: { message: 'alert_revision_conflict' } };
        }
        booking.automation_paused = true;
        Object.assign(row, { status: 'acknowledged', acknowledged_by: args.p_actor,
          acknowledged_at: now, revision: Number(row.revision) + 1 });
        return { data: { ...row }, error: null };
      },
    },
  };
});

const scopeMocks = vi.hoisted(() => ({ require: vi.fn() }));

vi.mock('@/lib/supabase', () => ({ supabase: database.supabase }));
vi.mock('../repository', () => ({ requireBookingOpsRecordScope: scopeMocks.require }));
vi.mock('../events', () => ({ recordBookingOpsEvent: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/crm/api-auth', () => ({
  requireCrmOperatorSession: vi.fn(async () => ({ session: { userId: 'operator-1', email: 'ops@example.test' } })),
}));
vi.mock('@/lib/reservations/access', () => ({
  resolveReservationAccess: vi.fn(async () => ({ accountId: 'account-a', actorId: 'operator-1', operatorRole: 'operator', isOpsAdmin: false })),
}));
vi.mock('../lifecycle-autopilot-service', () => ({ recordAndProcessBookingEvent: vi.fn(async () => ({ ok: true })) }));

import { recordBookingOpsEvent } from '../events';
import {
  acknowledgeOperatorAlert,
  buildOperatorAlertDedupeKey,
  reconcileOperatorAlertConditions,
  sanitizeOperatorAlertMetadata,
  type OperatorAlertCondition,
} from '../operator-alerts';
import { evaluateOpsTurnover } from '../ops-alert-engine';
import { GET as listAlerts } from '@/app/api/dashboard/booking-ops/alerts/route';
import { GET as getAlert, PATCH as patchAlert } from '@/app/api/dashboard/booking-ops/alerts/[id]/route';

const now = '2026-07-13T04:00:00.000Z';
const condition: OperatorAlertCondition = {
  code: 'CLEANING_NOT_ACCEPTED',
  incidentFamily: 'CLEANING_DELAY',
  sourceDomain: 'turnover',
  sourceGate: 'cleaning',
  severity: 'warning',
  title: 'Уборка не принята',
  description: 'Уборка требует внимания.',
  recommendedAction: 'Назначьте исполнителя.',
  deadlineAt: '2026-07-13T05:00:00.000Z',
  metadata: { minutesToCheckIn: 90 },
};
const reconcile = (conditions: OperatorAlertCondition[] = [condition], at = now) => reconcileOperatorAlertConditions({
  accountId: 'account-a', bookingId: 'booking-1', propertyId: 'property-1', conditions, now: at,
  managedSourceDomains: ['turnover'],
  nextCheckInAt: '2026-07-13T06:00:00.000Z',
});

function alertRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'alert-1', account_id: 'account-a', booking_id: 'booking-1', property_id: 'property-1', revision: 1,
    alert_code: condition.code, incident_family: condition.incidentFamily, source_domain: condition.sourceDomain,
    source_gate: condition.sourceGate, severity: condition.severity, status: 'open', title: condition.title,
    description: condition.description, recommended_action: condition.recommendedAction,
    dedupe_key: buildOperatorAlertDedupeKey({ bookingId: 'booking-1', propertyId: 'property-1', ...condition }),
    detected_at: now, deadline_at: condition.deadlineAt, next_check_in_at: '2026-07-13T06:00:00.000Z',
    acknowledged_at: null, resolved_at: null, metadata: condition.metadata, created_at: now, updated_at: now,
    ...overrides,
  };
}

beforeEach(() => {
  database.state.bookings = [{ id: 'booking-1', account_id: 'account-a', property_id: 'property-1' }];
  database.state.alerts = [];
  database.state.workerTasks = [];
  database.state.cleaningTasks = [];
  database.state.domainEvents = [];
  database.state.duplicateRaceRow = null;
  vi.clearAllMocks();
  scopeMocks.require.mockImplementation(async (bookingId: string, expectedScope: { accountId: string; propertyId: string }) => {
    const booking = database.state.bookings.find((row) => row.id === bookingId);
    if (!booking || booking.account_id !== expectedScope.accountId || booking.property_id !== expectedScope.propertyId) {
      throw new Error('booking_scope_mismatch');
    }
    return booking;
  });
});

describe('canonical Operator Alert reconciliation', () => {
  it('creates the first persistent alert', async () => {
    const result = await reconcile();
    expect(result).toMatchObject({ alertsCreated: 1, unchanged: 0 });
    expect(database.state.alerts).toHaveLength(1);
    expect(database.state.alerts[0]).toMatchObject({ account_id: 'account-a', incident_family: 'CLEANING_DELAY', source_domain: 'turnover' });
  });

  it('returns unchanged for an identical second evaluation', async () => {
    await reconcile();
    const second = await reconcile();
    expect(second).toMatchObject({ alertsCreated: 0, alertsUpdated: 0, unchanged: 1 });
    expect(database.state.alerts).toHaveLength(1);
  });

  it('updates an active alert when deadline, description, or action changes', async () => {
    database.state.alerts = [alertRow()];
    const changed = { ...condition, deadlineAt: '2026-07-13T04:30:00.000Z', description: 'Срок изменился.', recommendedAction: 'Свяжитесь с исполнителем.' };
    const result = await reconcile([changed]);
    expect(result.alertsUpdated).toBe(1);
    expect(database.state.alerts[0]).toMatchObject({ deadline_at: changed.deadlineAt, description: changed.description, recommended_action: changed.recommendedAction });
  });

  it('escalates and de-escalates the same active incident without duplicates', async () => {
    database.state.alerts = [alertRow()];
    const escalation = await reconcile([{ ...condition, severity: 'critical' }]);
    expect(escalation).toMatchObject({ alertsUpdated: 1, alertsEscalated: 1 });
    const decrease = await reconcile([{ ...condition, severity: 'info' }], '2026-07-13T04:05:00.000Z');
    expect(decrease).toMatchObject({ alertsUpdated: 1, alertsEscalated: 0 });
    expect(database.state.alerts).toHaveLength(1);
    expect(recordBookingOpsEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'ops_alert_escalated' }));
  });

  it('resolves a cleared condition and creates a new incident on recurrence', async () => {
    await reconcile();
    const firstId = database.state.alerts[0].id;
    expect((await reconcile([], '2026-07-13T04:10:00.000Z')).alertsResolved).toBe(1);
    expect(database.state.alerts[0].status).toBe('resolved');
    expect((await reconcile([condition], '2026-07-13T04:20:00.000Z')).alertsCreated).toBe(1);
    expect(database.state.alerts).toHaveLength(2);
    expect(database.state.alerts[1].id).not.toBe(firstId);
  });

  it('treats a duplicate-key creation race as idempotent success', async () => {
    database.state.duplicateRaceRow = alertRow({ id: 'raced-alert' });
    const result = await reconcile();
    expect(result).toMatchObject({ alertsCreated: 0, unchanged: 1 });
    expect(database.state.alerts).toHaveLength(1);
  });

  it('requires a fresh acknowledgement after escalation without resuming automation', async () => {
    database.state.alerts = [alertRow()];
    const acknowledged = await acknowledgeOperatorAlert('account-a', 'alert-1', 'operator-1', 1);
    expect(acknowledged.status).toBe('acknowledged');
    const escalated = await reconcile([{ ...condition, severity: 'critical' }]);
    expect(escalated.alertsEscalated).toBe(1);
    expect(database.state.alerts[0]).toMatchObject({ id: 'alert-1', status: 'open', severity: 'critical',
      resolved_at: null, revision: 3, acknowledged_by: null, acknowledged_at: null });
    await expect(acknowledgeOperatorAlert('account-a', 'alert-1', 'operator-1', acknowledged.revision))
      .rejects.toThrow('alert_revision_conflict');
    expect(database.state.bookings[0].automation_paused).toBe(true);
  });

  it('records one acknowledgement and rejects missing, stale or already acknowledged revisions', async () => {
    database.state.alerts = [alertRow()];
    await expect(acknowledgeOperatorAlert('account-a', 'alert-1', 'operator-1')).rejects.toThrow('alert_revision_required');
    const first = await acknowledgeOperatorAlert('account-a', 'alert-1', 'operator-1', 1);
    expect(first).toMatchObject({ status: 'acknowledged', acknowledgedBy: 'operator-1', revision: 2 });
    for (const revision of [1, first.revision]) {
      await expect(acknowledgeOperatorAlert('account-a', 'alert-1', 'operator-1', revision))
        .rejects.toThrow('alert_revision_conflict');
    }
    expect(database.state.alerts[0]).toMatchObject({ status: 'acknowledged', acknowledged_by: 'operator-1', revision: 2 });
    expect(database.state.bookings[0].automation_paused).toBe(true);
    expect(recordBookingOpsEvent).toHaveBeenCalledTimes(1);
  });

  it('rejects a supplied account that does not own the booking', async () => {
    await expect(reconcileOperatorAlertConditions({
      accountId: 'account-b', bookingId: 'booking-1', propertyId: 'property-1', managedSourceDomains: ['turnover'], conditions: [condition], now,
    })).rejects.toThrow('booking_account_mismatch');
    expect(database.state.alerts).toEqual([]);
  });

  it('fails closed if booking scope drifts before an alert mutation', async () => {
    database.state.alerts = [alertRow()];
    scopeMocks.require
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('booking_scope_mismatch'));

    await expect(reconcile([{ ...condition, description: 'Изменённое описание.' }]))
      .rejects.toThrow('booking_scope_mismatch');
    expect(database.state.alerts[0].description).toBe(condition.description);
  });

  it('does not resolve a pre-check-in alert during turnover reconciliation', async () => {
    database.state.alerts = [alertRow({
      id: 'guest-alert', source_domain: 'guest', source_gate: 'guest_data_completed',
      incident_family: 'GUEST_DATA', alert_code: 'GUEST_DATA_INCOMPLETE', dedupe_key: 'guest-dedupe',
    })];
    const result = await reconcile([]);
    expect(result.alertsResolved).toBe(0);
    expect(database.state.alerts[0].status).toBe('open');
  });

  it('does not resolve a turnover alert during pre-check-in reconciliation', async () => {
    database.state.alerts = [alertRow()];
    const result = await reconcileOperatorAlertConditions({
      accountId: 'account-a', bookingId: 'booking-1', propertyId: 'property-1',
      managedSourceDomains: ['guest', 'legal', 'payment', 'compliance', 'communication', 'booking'],
      conditions: [], now,
    });
    expect(result.alertsResolved).toBe(0);
    expect(database.state.alerts[0].status).toBe('open');
  });

  it('resolves active pre-check-in alerts when a terminal evaluation returns no conditions', async () => {
    database.state.alerts = [alertRow({
      id: 'guest-alert', source_domain: 'guest', source_gate: 'guest_data_completed',
      incident_family: 'GUEST_DATA', alert_code: 'GUEST_DATA_INCOMPLETE', dedupe_key: 'guest-dedupe',
    })];
    const result = await reconcileOperatorAlertConditions({
      accountId: 'account-a', bookingId: 'booking-1', propertyId: 'property-1',
      managedSourceDomains: ['guest', 'legal', 'payment', 'compliance', 'communication', 'booking'],
      conditions: [], now,
    });
    expect(result.alertsResolved).toBe(1);
    expect(database.state.alerts[0].status).toBe('resolved');
  });

  it('rejects conditions outside the managed source domains', async () => {
    await expect(reconcileOperatorAlertConditions({
      accountId: 'account-a', bookingId: 'booking-1', propertyId: 'property-1',
      managedSourceDomains: ['guest'], conditions: [condition], now,
    })).rejects.toThrow('operator_alert_source_domain_not_managed');
  });

  it('filters sensitive and unknown metadata', () => {
    expect(sanitizeOperatorAlertMetadata({
      minutesToCheckIn: 30, previousBookingId: 'booking-0', passportData: 'secret', messageBody: 'private', providerToken: 'token', arbitrary: 'value',
    })).toEqual({ minutesToCheckIn: 30, previousBookingId: 'booking-0' });
  });

  it('keeps the turnover engine incident key and generic fields compatible', () => {
    const result = evaluateOpsTurnover({
      turnoverId: 'booking-1', propertyId: 'property-1', nextBookingId: 'booking-1', now,
      nextCheckInAt: '2026-07-13T06:00:00.000Z', cleaning: null, linen: { status: 'verified' },
      inspection: { status: 'passed' }, maintenance: [], finalReady: true,
    });
    expect(result.conditions[0]).toMatchObject({
      incidentFamily: 'CLEANING_DELAY', sourceDomain: 'turnover', sourceGate: 'cleaning',
      dedupeKey: buildOperatorAlertDedupeKey({ bookingId: 'booking-1', propertyId: 'property-1', incidentFamily: 'CLEANING_DELAY', sourceDomain: 'turnover', sourceGate: 'cleaning' }),
    });
  });
});

describe('account-scoped alert routes', () => {
  it('lists only the current account alerts', async () => {
    database.state.alerts = [alertRow(), alertRow({ id: 'alert-b', account_id: 'account-b' })];
    const response = await listAlerts(new Request('http://localhost/api/dashboard/booking-ops/alerts'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0]).toMatchObject({ id: 'alert-1', accountId: 'account-a' });
  });

  it('returns not found for a cross-account GET', async () => {
    database.state.alerts = [alertRow({ id: 'alert-b', account_id: 'account-b' })];
    const response = await getAlert(new Request('http://localhost'), { params: Promise.resolve({ id: 'alert-b' }) });
    expect(response.status).toBe(404);
  });

  it('denies cross-account acknowledgement', async () => {
    database.state.alerts = [alertRow({ id: 'alert-b', account_id: 'account-b' })];
    const response = await patchAlert(new Request('http://localhost', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'acknowledge' }),
    }), { params: Promise.resolve({ id: 'alert-b' }) });
    expect(response.status).toBe(404);
    expect(database.state.alerts[0].status).toBe('open');
  });

  it('rejects an action outside the server allowlist', async () => {
    database.state.alerts = [alertRow()];
    const response = await patchAlert(new Request('http://localhost', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'update_any_table' }),
    }), { params: Promise.resolve({ id: 'alert-1' }) });
    expect(response.status).toBe(400);
    expect(database.state.alerts[0].status).toBe('open');
  });
});
