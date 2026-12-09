import {fixtureEntityMutation,fixturePropertyLease,fixtureManualLease,manualLeaseRpcNames,fixtureAvitoInitialNights} from './channel-manager-entity-fence-fixture';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Row = Record<string, any>;
const {
  processInboundBookingRequest,
  canAutoSendCommunicationIntent,
  updateBookingOpsRecord,
  cancelReservation,
  getUnifiedAvailability,
  restoreReservation,
  supabaseRpc,
  supabaseFrom,
} = vi.hoisted(() => ({
  processInboundBookingRequest: vi.fn(),
  canAutoSendCommunicationIntent: vi.fn(),
  updateBookingOpsRecord: vi.fn(),
  cancelReservation: vi.fn(),
  getUnifiedAvailability: vi.fn(),
  restoreReservation: vi.fn(),
  supabaseRpc: vi.fn(),
  supabaseFrom: vi.fn(),
}));
const tables: Record<string, Row[]> = {};

function rows(table: string): Row[] { return tables[table] ?? (tables[table] = []); }

class Query {
  private filtered: Row[];
  private deleteMode = false;
  constructor(private table: string, private options: { patch?: Row; count?: boolean; head?: boolean; deleteMode?: boolean } = {}) {
    this.filtered = [...rows(table)];
    this.deleteMode = options.deleteMode === true;
  }
  eq(column: string, value: unknown) { this.filtered = this.filtered.filter((row) => row[column] === value); return this; }
  neq(column: string, value: unknown) { this.filtered = this.filtered.filter((row) => row[column] !== value); return this; }
  gte(column: string, value: unknown) { this.filtered = this.filtered.filter((row) => String(row[column] ?? '') >= String(value)); return this; }
  lte(column: string, value: unknown) { this.filtered = this.filtered.filter((row) => String(row[column] ?? '') <= String(value)); return this; }
  lt(column: string, value: unknown) { this.filtered = this.filtered.filter((row) => String(row[column] ?? '') < String(value)); return this; }
  gt(column: string, value: unknown) { this.filtered = this.filtered.filter((row) => String(row[column] ?? '') > String(value)); return this; }
  in(column: string, values: unknown[]) { this.filtered = this.filtered.filter((row) => values.includes(row[column])); return this; }
  or() { return this; }
  order() { return this; }
  limit(value: number) { this.filtered = this.filtered.slice(0, value); return this; }
  select(_columns = '*', options?: { count?: string; head?: boolean }) {
    if (options) this.options = { ...this.options, count: Boolean(options.count), head: options.head };
    return this;
  }
  private execute() {
    if (this.deleteMode) {
      const remaining = rows(this.table).filter((row) => !this.filtered.some((item) => item.id === row.id));
      tables[this.table] = remaining;
      return { data: this.filtered, error: null, count: this.filtered.length };
    }
    if (this.options.patch) for (const row of this.filtered) Object.assign(row, this.options.patch);
    return { data: this.options.head ? null : this.filtered, error: null, count: this.options.count ? this.filtered.length : null };
  }
  async single() {
    const result = this.execute();
    return { data: result.data?.[0] ?? null, error: result.data?.[0] ? null : { message: 'not found' } };
  }
  async maybeSingle() {
    const result = this.execute();
    return { data: result.data?.[0] ?? null, error: null };
  }
  then(resolve: (value: ReturnType<Query['execute']>) => void) { resolve(this.execute()); }
}

function insertWithGuard(table: string, input: Row | Row[]) {
  const incoming = (Array.isArray(input) ? input : [input]).map((row) => ({ ...row }));
  for (const candidate of incoming) {
    const liveType = candidate.import_type === 'initial_sync' || candidate.import_type === 'incremental_sync';
    if (table === 'booking_channel_import_runs' && liveType && candidate.status === 'running') {
      const exists = rows(table).some((row) => (
        row.connection_id === candidate.connection_id
        && (row.import_type === 'initial_sync' || row.import_type === 'incremental_sync')
        && row.status === 'running'
      ));
      if (exists) {
        return {
          select: () => ({
            single: async () => ({
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint "booking_channel_import_runs_one_running_live_sync"' },
            }),
            maybeSingle: async () => ({
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            }),
          }),
        };
      }
    }
  }
  rows(table).push(...incoming);
  const query = new Query(table);
  (query as any).filtered = incoming;
  return query;
}

const SCHEMA_READY_PAYLOAD = {
  schemaVersion: 2,
  initialSyncTypeReady: true,
  incrementalSyncTypeReady: true,
  atomicRunningGuardReady: true,
  atomicLiveSyncGuardReady: true,
  cursorStorageReady: true,
  atomicCommitRpcReady: true,
  replayFinalizeRpcReady: true,
  scopedConnectionWritesReady: true,
  ready: true,
};

function validateConnectionScopeInMemory(connectionId: string, expectedScope: unknown) {
  const expected = expectedScope && typeof expectedScope === 'object' ? expectedScope as Row : null;
  const connection = rows('booking_channel_manager_connections').find((row) => row.id === connectionId);
  if (!connection) {
    return { data: { success: false, code: 'connection_not_found', message: 'connection not found' }, error: null };
  }
  if (!expected) {
    return { data: { success: false, code: 'connection_scope_invalid', message: 'expected scope missing' }, error: null };
  }
  const property = rows('booking_property_setup_profiles').find((row) => row.id === connection.property_setup_id);
  const accountId = String(connection.metadata?.accountId ?? '');
  if (
    String(connection.owner_setup_id ?? '') !== String(expected.ownerSetupId ?? '')
    || String(connection.property_setup_id ?? '') !== String(expected.propertySetupId ?? '')
    || String(property?.owner_setup_id ?? '') !== String(expected.ownerSetupId ?? '')
    || String(property?.property_id ?? '') !== String(expected.propertyId ?? '')
    || accountId !== String(expected.accountId ?? '')
  ) {
    return { data: { success: false, code: 'account_scope_mismatch', message: 'connection scope changed' }, error: null };
  }
  return null;
}

function setLiveSyncLeaseInMemory(args: Record<string, unknown> = {}) {
  const connectionId = String(args.p_connection_id ?? '');
  const scopeFailure = validateConnectionScopeInMemory(connectionId, args.p_expected_scope);
  if (scopeFailure) return scopeFailure;
  const connection = rows('booking_channel_manager_connections').find((row) => row.id === connectionId)!;
  const lease = args.p_lease && typeof args.p_lease === 'object' ? args.p_lease as Row : {};
  connection.metadata = { ...(connection.metadata ?? {}), liveSyncLease: lease };
  if (args.p_updated_at) connection.updated_at = args.p_updated_at;
  if (args.p_last_import_at) connection.last_import_at = args.p_last_import_at;
  return { data: { success: true }, error: null };
}

function updateLiveConnectionScopedInMemory(args: Record<string, unknown> = {}) {
  const connectionId = String(args.p_connection_id ?? '');
  const scopeFailure = validateConnectionScopeInMemory(connectionId, args.p_expected_scope);
  if (scopeFailure) return scopeFailure;
  const connection = rows('booking_channel_manager_connections').find((row) => row.id === connectionId)!;
  const patch = args.p_patch && typeof args.p_patch === 'object' ? args.p_patch as Row : {};
  Object.assign(connection, patch);
  return { data: { success: true, connection: { ...connection } }, error: null };
}

function updateImportRunScopedInMemory(args: Record<string, unknown> = {}) {
  const connectionId = String(args.p_connection_id ?? '');
  const scopeFailure = validateConnectionScopeInMemory(connectionId, args.p_expected_scope);
  if (scopeFailure) return scopeFailure;
  const runId = String(args.p_run_id ?? '');
  const run = rows('booking_channel_import_runs').find(
    (row) => row.id === runId && row.connection_id === connectionId,
  );
  if (!run) {
    return { data: { success: false, code: 'import_run_not_found', message: 'import run not found in connection scope' }, error: null };
  }
  const patch = args.p_patch && typeof args.p_patch === 'object' ? args.p_patch as Row : {};
  Object.assign(run, patch);
  return { data: { success: true, run: { ...run } }, error: null };
}

function acquireLiveSyncGuardScopedInMemory(args: Record<string, unknown> = {}) {
  const connectionId = String(args.p_connection_id ?? '');
  const scopeFailure = validateConnectionScopeInMemory(connectionId, args.p_expected_scope);
  if (scopeFailure) return scopeFailure;
  const importType = String(args.p_import_type ?? '');
  const liveTypes = ['initial_sync', 'incremental_sync', 'reconciliation_recovery'];
  const exists = rows('booking_channel_import_runs').some((row) => (
    row.connection_id === connectionId
    && liveTypes.includes(String(row.import_type ?? ''))
    && row.status === 'running'
  ));
  if (exists) {
    return {
      data: {
        success: false,
        code: 'execution_guard',
        message: 'live sync already running for this connection',
      },
      error: null,
    };
  }
  const startedAt = String(args.p_started_at ?? new Date().toISOString());
  const connection = rows('booking_channel_manager_connections').find((row) => row.id === connectionId);
  const metadata = args.p_metadata && typeof args.p_metadata === 'object'
    ? { ...(args.p_metadata as Row) }
    : {};
  const run = {
    id: String(args.p_run_id ?? ''),
    connection_id: connectionId,
    provider: String(args.p_provider ?? connection?.provider ?? ''),
    status: 'running',
    import_type: importType,
    started_at: startedAt,
    finished_at: null,
    imported_objects_count: 0,
    imported_bookings_count: 0,
    imported_calendar_days_count: 0,
    imported_prices_count: 0,
    warnings: [],
    errors: [],
    safe_summary: null,
    metadata,
    created_at: startedAt,
    updated_at: startedAt,
  };
  rows('booking_channel_import_runs').push(run);
  return { data: { success: true, run: { ...run } }, error: null };
}

// Legacy in-memory RPC contract; real transaction behaviour is separately
// tested on the full migrated PostgreSQL schema.
vi.mock('../channel-import-transaction-runtime',()=>({runSutochnoImportTransaction:async(work:()=>Promise<unknown>)=>work()}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => supabaseFrom(...args),
    rpc: (...args: unknown[]) => args[0]==='booking_cm_mutate_import_entities_v1'?fixtureEntityMutation(rows,(args[1]??{}) as Row):manualLeaseRpcNames.includes(String(args[0]))?fixtureManualLease(rows,String(args[0]),(args[1]??{}) as Row):supabaseRpc(...args),
  },
}));
vi.mock('../communication-auto-send-policy', () => ({
  canAutoSendCommunicationIntent,
  attachAutoSendDecisionMetadata: (metadata: Row, decision: unknown) => ({ ...metadata, auto_send_decision: decision }),
}));
vi.mock('../real-booking-intake-autopilot', () => ({ processInboundBookingRequest }));
vi.mock('../repository', () => ({ updateBookingOpsRecord }));
vi.mock('@/lib/reservations/ledger', () => ({ cancelReservation, getUnifiedAvailability, restoreReservation }));
vi.mock('../availability-overbooking-protection', () => ({
  auditChannelImportAvailability: vi.fn(async () => []),
}));

import { initializeChannelManagerConnection, registerManualChannelSnapshot } from '../channel-manager-access-import';
import {
  STALE_INITIAL_SYNC_TIMEOUT_MS,
  acquireChannelLiveSyncGuard,
  clearChannelLiveCoreSchemaStateCache,
  createChannelLiveCoreAdapter,
  getChannelLiveCoreStatus,
  probeChannelLiveCoreSchema,
  recoverStaleInitialSyncRuns,
  resolveChannelLiveSyncFinalStatus,
  runChannelManagerInitialSync,
  setChannelLiveCoreSchemaReadyOverride,
  setChannelLiveCoreSchemaStateOverride,
} from '../channel-manager-live-core';
import { ASI_PRODUCT_ROADMAP } from '@/lib/roadmap/asi-product-roadmap';
import { allRoadmapStages } from '@/lib/roadmap/summary';

const OWNER_ID = '10000000-0000-4000-8000-000000000001';
const PROPERTY_ID = '20000000-0000-4000-8000-000000000002';
const BOOKING_OPS_ID = '30000000-0000-4000-8000-000000000003';
const ACCOUNT_ID = 'account-live-core';

function baseSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    objects: [{
      external_object_id: 'ext-1',
      title: 'Лесной дом',
      city: 'Тверь',
      capacity: 4,
      property_setup_id: PROPERTY_ID,
      ...(overrides.object as Row | undefined),
    }],
    bookings: [{
      external_booking_id: 'book-1',
      external_object_id: 'ext-1',
      guest_safe_name: 'Анна',
      checkin_date: '2026-07-10',
      checkout_date: '2026-07-12',
      status: 'confirmed',
      ...(overrides.booking as Row | undefined),
    }],
    calendar: [{ external_object_id: 'ext-1', date: '2026-07-10', availability_status: 'booked' }],
    pricing: [{ external_object_id: 'ext-1', date: '2026-07-11', price_amount: 5000, currency: 'RUB' }],
  };
}

beforeEach(() => {
  for (const key of Object.keys(tables)) tables[key] = [];
  rows('properties').push({ id: 'prop-a', account_id: ACCOUNT_ID }, { id: 'prop-b', account_id: ACCOUNT_ID });
  rows('booking_owner_setup_profiles').push({ id: OWNER_ID });
  rows('booking_property_setup_profiles').push({
    id: PROPERTY_ID,
    owner_setup_id: OWNER_ID,
    property_id: 'prop-a',
    title: 'Лесной дом',
    address_city: 'Тверь',
    guest_capacity: 4,
    channel_access_status: 'not_requested',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  canAutoSendCommunicationIntent.mockReset();
  processInboundBookingRequest.mockReset();
  updateBookingOpsRecord.mockReset();
  cancelReservation.mockReset();
  getUnifiedAvailability.mockReset();
  restoreReservation.mockReset();
  supabaseRpc.mockReset();
  supabaseFrom.mockReset();
  clearChannelLiveCoreSchemaStateCache();
  setChannelLiveCoreSchemaStateOverride(null);

  supabaseFrom.mockImplementation((table: string) => ({
    select: vi.fn((_columns = '*', options?: { count?: string; head?: boolean }) => new Query(table, { count: Boolean(options?.count), head: options?.head })),
    insert: vi.fn((input: Row | Row[]) => insertWithGuard(table, input)),
    upsert: vi.fn((input: Row | Row[], options?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
      const incoming = Array.isArray(input) ? input : [input];
      const affected: Row[] = [];
      for (const candidate of incoming) {
        const keys = options?.onConflict?.split(',') ?? ['id'];
        const existing = rows(table).find((row) => keys.every((key) => row[key] === candidate[key]));
        if (existing) {
          if (!options?.ignoreDuplicates) Object.assign(existing, candidate);
          affected.push(existing);
        } else {
          const stored = { ...candidate };
          rows(table).push(stored);
          affected.push(stored);
        }
      }
      const query = new Query(table);
      (query as any).filtered = affected;
      return query;
    }),
    update: vi.fn((patch: Row) => new Query(table, { patch })),
    delete: vi.fn(() => new Query(table, { deleteMode: true })),
  }));
  supabaseRpc.mockImplementation(async (fnName: string, args?: Record<string, unknown>) => {
    if(fnName==='booking_cm_fill_avito_initial_nights_v1')return fixtureAvitoInitialNights(rows,args??{});
    if (fnName === 'channel_manager_live_core_schema_state') {
      return { data: { ...SCHEMA_READY_PAYLOAD }, error: null };
    }
    if (fnName === 'channel_manager_live_scope_guard_state_v1') {
      return { data: { scopedConnectionWritesReady: true }, error: null };
    }
    if (['acquire_booking_ops_alert_run_lock', 'release_booking_ops_alert_run_lock', 'booking_cm_renew_live_lease_v1'].includes(fnName)) return fixturePropertyLease(rows,fnName,args??{});
    if (fnName === 'channel_manager_set_live_sync_lease_scoped_v1') {
      return setLiveSyncLeaseInMemory(args ?? {});
    }
    if (fnName === 'channel_manager_update_live_connection_scoped_v1') {
      return updateLiveConnectionScopedInMemory(args ?? {});
    }
    if (fnName === 'channel_manager_acquire_live_sync_guard_scoped_v1') {
      return acquireLiveSyncGuardScopedInMemory(args ?? {});
    }
    if (fnName === 'channel_manager_update_import_run_scoped_v1') {
      return updateImportRunScopedInMemory(args ?? {});
    }
    return { data: null, error: { message: `unexpected rpc ${fnName}` } };
  });

  canAutoSendCommunicationIntent.mockResolvedValue({ eligible: false, reason: 'global_off' });
  processInboundBookingRequest.mockImplementation(async (
    input: Record<string, unknown>,
    _source?: string,
    options?: { channelManagerScope?: { accountId: string; propertyId: string } },
  ) => {
    const scopeAccountId = options?.channelManagerScope?.accountId ?? ACCOUNT_ID;
    const scopePropertyId = options?.channelManagerScope?.propertyId
      ?? String(input.propertyId ?? 'prop-a');
    const existing = rows('booking_ops_records').find((row) => row.id === BOOKING_OPS_ID);
    if (!existing) {
      rows('booking_ops_records').push({
        id: BOOKING_OPS_ID,
        account_id: scopeAccountId,
        property_id: scopePropertyId,
        booking_id: input.bookingReference ?? input.externalSourceId ?? null,
        guest_name: input.guestName,
        guest_count: input.guestCount ?? 2,
        check_in_at: input.checkInAt
          ? `${String(input.checkInAt).slice(0, 10)}T00:00:00.000Z`
          : null,
        check_out_at: input.checkOutAt
          ? `${String(input.checkOutAt).slice(0, 10)}T00:00:00.000Z`
          : null,
        normalized_status: 'confirmed',
        unit_id: null,
      });
    } else {
      if (existing.account_id == null) existing.account_id = scopeAccountId;
      if (existing.property_id == null) existing.property_id = scopePropertyId;
    }
    return { bookingId: BOOKING_OPS_ID, intakeStatus: 'processed' };
  });
  updateBookingOpsRecord.mockResolvedValue({ ok: true });
  cancelReservation.mockImplementation(async (input: { reservationId: string; accountId: string }) => {
    const booking = rows('booking_ops_records').find((row) => row.id === input.reservationId && row.account_id === input.accountId);
    if (!booking) throw new Error('not_found');
    if (booking.normalized_status === 'cancelled') return { changed: false };
    booking.normalized_status = 'cancelled';
    booking.cancelled_at = new Date().toISOString();
    for (const hold of rows('booking_availability_holds').filter((row) => row.booking_id === input.reservationId)) {
      hold.status = 'released';
    }
    rows('reservation_ledger_audit').push({
      action: 'reservation_cancelled',
      account_id: input.accountId,
      booking_ops_record_id: input.reservationId,
    });
    return { changed: true };
  });
  restoreReservation.mockImplementation(async (input: { reservationId: string; accountId: string }) => {
    const booking = rows('booking_ops_records').find((row) => row.id === input.reservationId && row.account_id === input.accountId);
    if (!booking) throw new Error('not_found');
    if (booking.normalized_status !== 'cancelled') return { changed: false, blocked: false, conflicts: [] };
    booking.normalized_status = 'confirmed';
    booking.cancelled_at = null;
    rows('reservation_ledger_audit').push({
      action: 'reservation_restored',
      account_id: input.accountId,
      booking_ops_record_id: input.reservationId,
    });
    return { changed: true, blocked: false, conflicts: [] };
  });
  getUnifiedAvailability.mockResolvedValue({ available: true, conflicts: [] });
  setChannelLiveCoreSchemaReadyOverride(true);
});

describe('Channel Manager Live Core repairs', () => {
  it('allows exactly one of two concurrent initial sync acquisitions', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const [first, second] = await Promise.all([
      acquireChannelLiveSyncGuard(connection.id),
      acquireChannelLiveSyncGuard(connection.id),
    ]);
    const successes = [first, second].filter((item) => item.ok);
    const failures = [first, second].filter((item) => !item.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    if (!failures[0]!.ok) expect(failures[0].code).toBe('execution_guard');
    expect(rows('booking_channel_import_runs').filter((row) => row.status === 'running')).toHaveLength(1);
  });

  it('fails closed if canonical property scope drifts at live-run creation', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    const baseRpc = supabaseRpc.getMockImplementation()!;
    let drifted = false;
    supabaseRpc.mockImplementation(async (fnName: string, args?: Record<string, unknown>) => {
      if (fnName === 'channel_manager_acquire_live_sync_guard_scoped_v1' && !drifted) {
        drifted = true;
        rows('booking_property_setup_profiles')[0].property_id = 'prop-drifted';
      }
      return baseRpc(fnName, args);
    });

    await expect(acquireChannelLiveSyncGuard(connection.id)).rejects.toMatchObject({
      code: 'account_scope_mismatch',
    });
    expect(rows('booking_channel_import_runs')).toHaveLength(0);
  });

  it('recovers a stale running run before allowing a replacement', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const staleStarted = new Date(Date.now() - STALE_INITIAL_SYNC_TIMEOUT_MS - 1000).toISOString();
    rows('booking_channel_import_runs').push({
      id: '50000000-0000-4000-8000-000000000005',
      connection_id: connection.id,
      provider: 'manual',
      status: 'running',
      import_type: 'initial_sync',
      started_at: staleStarted,
      created_at: staleStarted,
      updated_at: staleStarted,
      warnings: [],
      errors: [],
      metadata: { liveCoreStage: 'import_bookings', liveCoreCounters: { imported: 1, failed: 0 } },
      imported_objects_count: 1,
      imported_bookings_count: 1,
      imported_calendar_days_count: 0,
      imported_prices_count: 0,
    });
    const recovered = await recoverStaleInitialSyncRuns(connection.id);
    expect(recovered).toEqual(['50000000-0000-4000-8000-000000000005']);
    const stale = rows('booking_channel_import_runs')[0];
    expect(stale.status).toBe('failed');
    expect(stale.metadata.staleRecovered).toBe(true);
    expect(stale.metadata.liveCoreCounters.imported).toBe(1);
    const next = await acquireChannelLiveSyncGuard(connection.id);
    expect(next.ok).toBe(true);
  });

  it('does not update last_success_at when blocker warnings force failed status', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const priorSuccess = '2026-07-01T00:00:00.000Z';
    rows('booking_channel_manager_connections')[0].last_success_at = priorSuccess;
    processInboundBookingRequest.mockRejectedValue(new Error('intake boom'));
    const result = await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    expect(result.status).toBe('failed');
    expect(resolveChannelLiveSyncFinalStatus(result.counters, result.warnings)).toBe('failed');
    expect(rows('booking_channel_manager_connections')[0].last_success_at).toBe(priorSuccess);
    expect(rows('booking_channel_manager_connections')[0].metadata.lastSuccessfulInitialSyncAt).toBeUndefined();
    expect(rows('booking_channel_manager_connections')[0].status).toBe('import_failed');
    const status = await getChannelLiveCoreStatus(connection.id);
    expect(status.blocker).toBeTruthy();
    expect(status.warning).toBeNull();
  });

  it('fails closed when connection scope drifts before the final live-core write', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    const baseRpc = supabaseRpc.getMockImplementation();
    expect(baseRpc).toBeTruthy();
    let drifted = false;
    supabaseRpc.mockImplementation(async (fnName: string, args?: Record<string, unknown>) => {
      if (fnName === 'channel_manager_update_live_connection_scoped_v1' && !drifted) {
        drifted = true;
        const property = rows('booking_property_setup_profiles').find((row) => row.id === PROPERTY_ID)!;
        property.owner_setup_id = '10000000-0000-4000-8000-000000000099';
      }
      return baseRpc!(fnName, args);
    });

    const result = await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });

    expect(result.status).toBe('failed');
    expect(result.safeError?.code).toBe('account_scope_mismatch');
    expect(rows('booking_channel_manager_connections')[0].last_success_at ?? null).toBeNull();
    expect(rows('booking_channel_manager_connections')[0].metadata.lastSuccessfulInitialSyncAt).toBeUndefined();
  });

  it('fails closed when canonical scope drifts before run progress and still marks the run failed', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    const baseRpc = supabaseRpc.getMockImplementation();
    expect(baseRpc).toBeTruthy();
    let drifted = false;

    supabaseRpc.mockImplementation(async (fnName: string, args?: Record<string, unknown>) => {
      if (fnName === 'channel_manager_update_import_run_scoped_v1' && !drifted) {
        drifted = true;
        const property = rows('booking_property_setup_profiles').find((row) => row.id === PROPERTY_ID)!;
        property.owner_setup_id = '10000000-0000-4000-8000-000000000099';
      }
      return baseRpc!(fnName, args);
    });

    const result = await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });

    expect(drifted).toBe(true);
    expect(result.status).toBe('failed');
    expect(result.safeError?.code).toBe('account_scope_mismatch');
    const run = rows('booking_channel_import_runs').find((row) => row.connection_id === connection.id);
    expect(run?.status).toBe('failed');
    expect(run?.metadata?.liveCoreStage).toBe('failed');
    expect(rows('booking_channel_manager_connections')[0].last_success_at ?? null).toBeNull();
    expect(rows('booking_channel_manager_connections')[0].metadata.lastSuccessfulInitialSyncAt).toBeUndefined();
  });

  it('marks overall status failed when booking processing has counters.failed > 0', async () => {
    expect(resolveChannelLiveSyncFinalStatus(
      { imported: 0, updated: 0, cancelled: 0, skipped: 1, failed: 1, objects: 1, calendarDays: 0, prices: 0, created: 0, restored: 0 },
      [{ type: 'booking_sync_failed', severity: 'blocker', message: 'x' }],
    )).toBe('failed');
    expect(resolveChannelLiveSyncFinalStatus(
      { imported: 1, updated: 0, cancelled: 0, skipped: 0, failed: 0, objects: 1, calendarDays: 0, prices: 0, created: 1, restored: 0 },
      [{ type: 'object_not_confirmed', severity: 'warning', message: 'x' }],
    )).toBe('completed_with_warnings');
    expect(resolveChannelLiveSyncFinalStatus(
      { imported: 1, updated: 0, cancelled: 0, skipped: 0, failed: 0, objects: 1, calendarDays: 0, prices: 0, created: 1, restored: 0 },
      [],
    )).toBe('completed');
  });

  it('prevents date mutation when availability has a confirmed conflict', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    const booking = rows('booking_ops_records').find((row) => row.id === BOOKING_OPS_ID);
    expect(booking).toBeTruthy();
    Object.assign(booking!, {
      account_id: ACCOUNT_ID,
      property_id: 'prop-a',
      unit_id: null,
      guest_name: 'Анна',
      check_in_at: '2026-07-10T00:00:00.000Z',
      check_out_at: '2026-07-12T00:00:00.000Z',
      normalized_status: 'confirmed',
    });
    getUnifiedAvailability.mockResolvedValueOnce({
      available: false,
      conflicts: [{ kind: 'reservation', id: 'other', reference: 'ASI', dateFrom: '2026-07-11', dateTo: '2026-07-13' }],
    });
    updateBookingOpsRecord.mockClear();
    const result = await runChannelManagerInitialSync({
      connectionId: connection.id,
      snapshot: baseSnapshot({ booking: { checkin_date: '2026-07-11', checkout_date: '2026-07-13', status: 'modified' } }),
    });
    expect(result.status).toBe('failed');
    expect(result.counters.failed).toBeGreaterThanOrEqual(1);
    expect(result.warnings.some((item) => item.type === 'availability_conflict' && item.severity === 'blocker')).toBe(true);
    expect(updateBookingOpsRecord).not.toHaveBeenCalled();
    expect(rows('booking_ops_records').find((row) => row.id === BOOKING_OPS_ID)?.check_in_at).toBe('2026-07-10T00:00:00.000Z');
  });

  it('uses canonical cancellation that releases holds and writes audit', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    const booking = rows('booking_ops_records').find((row) => row.id === BOOKING_OPS_ID);
    expect(booking).toBeTruthy();
    Object.assign(booking!, {
      account_id: ACCOUNT_ID,
      property_id: 'prop-a',
      guest_name: 'Анна',
      check_in_at: '2026-07-10T00:00:00.000Z',
      check_out_at: '2026-07-12T00:00:00.000Z',
      normalized_status: 'confirmed',
    });
    rows('booking_availability_holds').push({
      id: 'hold-1',
      booking_id: BOOKING_OPS_ID,
      account_id: ACCOUNT_ID,
      status: 'active',
    });
    const result = await runChannelManagerInitialSync({
      connectionId: connection.id,
      snapshot: baseSnapshot({ booking: { status: 'cancelled' } }),
    });
    expect(result.counters.cancelled).toBe(1);
    expect(cancelReservation).toHaveBeenCalledWith(expect.objectContaining({
      accountId: ACCOUNT_ID,
      reservationId: BOOKING_OPS_ID,
    }));
    expect(rows('booking_availability_holds')[0].status).toBe('released');
    expect(rows('reservation_ledger_audit')[0].action).toBe('reservation_cancelled');
  });

  it('fails closed when account_id is missing for cancellation', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    const booking = rows('booking_ops_records').find((row) => row.id === BOOKING_OPS_ID);
    expect(booking).toBeTruthy();
    Object.assign(booking!, {
      account_id: null,
      property_id: 'prop-a',
      guest_name: 'Анна',
      check_in_at: '2026-07-10T00:00:00.000Z',
      check_out_at: '2026-07-12T00:00:00.000Z',
      normalized_status: 'confirmed',
    });
    // Even legacy connection metadata must respect the account that owns the property.
    const connRow = rows('booking_channel_manager_connections').find((row) => row.id === connection.id)!;
    const { accountId: _removed, ...restMeta } = (connRow.metadata ?? {}) as Row;
    connRow.metadata = restMeta;
    const result = await runChannelManagerInitialSync({
      connectionId: connection.id,
      snapshot: baseSnapshot({ booking: { status: 'cancelled' } }),
    });
    expect(result.status).toBe('failed');
    expect(result.warnings.some((item) => item.type === 'account_scope_mismatch' && item.severity === 'blocker')).toBe(true);
    expect(cancelReservation).not.toHaveBeenCalled();
    expect(rows('booking_ops_records').find((row) => row.id === BOOKING_OPS_ID)?.normalized_status).toBe('confirmed');
  });

  it('does not store the full manual snapshot in connection metadata', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    await registerManualChannelSnapshot(connection.id, baseSnapshot());
    const meta = rows('booking_channel_manager_connections')[0].metadata;
    expect(meta.lastManualSnapshot).toBeUndefined();
    expect(meta.lastManualSnapshotReceipt?.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    expect(meta.lastManualSnapshotReceipt?.rowCounts?.bookings).toBe(1);

    await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    const after = rows('booking_channel_manager_connections')[0].metadata;
    expect(after.lastManualSnapshot).toBeUndefined();
    expect(JSON.stringify(after)).not.toMatch(/guest_safe_name|Анна/);
  });

  it('requires snapshot payload again or explicit reuseImportedRows', async () => {
    expect(() => createChannelLiveCoreAdapter('manual')).toThrow(/снимок|reuseImportedRows/i);
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const missing = await runChannelManagerInitialSync({ connectionId: connection.id });
    expect(missing.status).toBe('failed');
    expect(missing.safeError?.message).toMatch(/снимок|reuseImportedRows/i);
  });

  it('exposes a clear blocker when Live Core migration is missing', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    setChannelLiveCoreSchemaReadyOverride(false);
    const probe = await probeChannelLiveCoreSchema(connection.id);
    expect(probe.ready).toBe(false);
    const status = await getChannelLiveCoreStatus(connection.id);
    expect(status.schemaReady).toBe(false);
    expect(status.initialSyncEnabled).toBe(false);
    expect(status.blocker).toMatch(/миграц/i);
    const guard = await acquireChannelLiveSyncGuard(connection.id);
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.code).toBe('migration_missing');
  });

  it('probes schema readiness without insert/delete side effects', async () => {
    setChannelLiveCoreSchemaStateOverride(null);
    clearChannelLiveCoreSchemaStateCache();
    supabaseFrom.mockClear();
    supabaseRpc.mockReset();
    supabaseRpc.mockResolvedValueOnce({
      data: { schemaVersion: 1, initialSyncTypeReady: true, atomicRunningGuardReady: true, ready: true },
      error: null,
    });
    supabaseRpc.mockResolvedValueOnce({
      data: { scopedConnectionWritesReady: true },
      error: null,
    });
    const before = rows('booking_channel_import_runs').length;
    const probe = await probeChannelLiveCoreSchema();
    expect(probe.ready).toBe(true);
    expect(supabaseRpc).toHaveBeenCalledWith('channel_manager_live_core_schema_state');
    expect(supabaseFrom).not.toHaveBeenCalled();
    expect(rows('booking_channel_import_runs')).toHaveLength(before);
  });

  it('is not ready when only the initial_sync constraint is present', async () => {
    setChannelLiveCoreSchemaStateOverride(null);
    clearChannelLiveCoreSchemaStateCache();
    supabaseRpc.mockResolvedValueOnce({
      data: { schemaVersion: 1, initialSyncTypeReady: true, atomicRunningGuardReady: false, ready: false },
      error: null,
    });
    const probe = await probeChannelLiveCoreSchema();
    expect(probe.ready).toBe(false);
    expect(probe.initialSyncTypeReady).toBe(true);
    expect(probe.atomicRunningGuardReady).toBe(false);
    expect(probe.blocker).toMatch(/guard index/i);
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const status = await getChannelLiveCoreStatus(connection.id);
    expect(status.initialSyncEnabled).toBe(false);
    expect(status.liveCoreEnabled).toBe(false);
  });

  it('is not ready when only the unique running-run index is present', async () => {
    setChannelLiveCoreSchemaStateOverride(null);
    clearChannelLiveCoreSchemaStateCache();
    supabaseRpc.mockResolvedValueOnce({
      data: { schemaVersion: 1, initialSyncTypeReady: false, atomicRunningGuardReady: true, ready: false },
      error: null,
    });
    const probe = await probeChannelLiveCoreSchema();
    expect(probe.ready).toBe(false);
    expect(probe.initialSyncTypeReady).toBe(false);
    expect(probe.atomicRunningGuardReady).toBe(true);
    expect(probe.blocker).toMatch(/initial_sync/i);
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    expect((await getChannelLiveCoreStatus(connection.id)).initialSyncEnabled).toBe(false);
  });

  it('is ready only when both schema components are present', async () => {
    setChannelLiveCoreSchemaStateOverride(null);
    clearChannelLiveCoreSchemaStateCache();
    supabaseRpc.mockResolvedValueOnce({
      data: { schemaVersion: 1, initialSyncTypeReady: true, atomicRunningGuardReady: true, ready: true },
      error: null,
    });
    const probe = await probeChannelLiveCoreSchema();
    expect(probe).toMatchObject({
      ready: true,
      initialSyncTypeReady: true,
      atomicRunningGuardReady: true,
      blocker: null,
    });
  });

  it('is not ready when the canonical connection-scope guard migration is missing', async () => {
    setChannelLiveCoreSchemaStateOverride(null);
    clearChannelLiveCoreSchemaStateCache();
    supabaseRpc.mockResolvedValueOnce({
      data: { schemaVersion: 1, initialSyncTypeReady: true, atomicRunningGuardReady: true, ready: true },
      error: null,
    });
    supabaseRpc.mockResolvedValueOnce({
      data: { scopedConnectionWritesReady: false },
      error: null,
    });
    const probe = await probeChannelLiveCoreSchema();
    expect(probe.ready).toBe(false);
    expect(probe.scopedConnectionWritesReady).toBe(false);
    expect(probe.blocker).toMatch(/canonical scope guard/i);
  });

  it('fails closed when the schema RPC is missing or failing', async () => {
    setChannelLiveCoreSchemaStateOverride(null);
    clearChannelLiveCoreSchemaStateCache();
    supabaseRpc.mockResolvedValueOnce({
      data: null,
      error: { code: '42883', message: 'function channel_manager_live_core_schema_state() does not exist' },
    });
    const probe = await probeChannelLiveCoreSchema();
    expect(probe.ready).toBe(false);
    expect(probe.blocker).toMatch(/миграц/i);
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const status = await getChannelLiveCoreStatus(connection.id);
    expect(status.initialSyncEnabled).toBe(false);
    expect(status.blocker).toMatch(/миграц/i);
  });

  it('shows the concrete blocker warning before the generic safeError', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual');
    const now = new Date().toISOString();
    rows('booking_channel_import_runs').push({
      id: '60000000-0000-4000-8000-000000000006',
      connection_id: connection.id,
      provider: 'manual',
      status: 'failed',
      import_type: 'initial_sync',
      started_at: now,
      finished_at: now,
      created_at: now,
      updated_at: now,
      warnings: [{ type: 'availability_conflict', severity: 'blocker', message: 'Подтверждённый конфликт доступности — даты не изменены.' }],
      errors: [],
      metadata: {
        liveCoreStage: 'failed',
        safeError: { stage: 'process_bookings', code: 'sync_failed', message: 'Initial sync завершён с blocker/ошибками обработки.', retryable: true },
      },
      imported_objects_count: 0,
      imported_bookings_count: 0,
      imported_calendar_days_count: 0,
      imported_prices_count: 0,
    });
    const status = await getChannelLiveCoreStatus(connection.id);
    expect(status.blocker).toBe('Подтверждённый конфликт доступности — даты не изменены.');
    expect(status.blocker).not.toMatch(/Initial sync завершён с blocker/i);
  });

  it('keeps roadmap honest: Live Core in progress until activation', () => {
    const byId = Object.fromEntries(allRoadmapStages(ASI_PRODUCT_ROADMAP).map((stage) => [stage.id, stage]));
    expect(byId['ch-live-core']?.status).toBe('in_progress');
    expect(byId['ch-live-core']?.currentState).toMatch(/acceptance harness is available/i);
    expect(byId['ch-live-core']?.currentState).toMatch(/remains in progress until the harness is run successfully in production/i);
    expect(byId['ch-initial-incremental-sync']?.status).toBe('in_progress');
    expect(byId['ch-initial-incremental-sync']?.currentState).toMatch(/Live Incremental Sync v1 is implemented/i);
    expect(byId['ch-initial-incremental-sync']?.currentState).toMatch(/Polling, webhooks/i);
    expect(byId['ch-first-real-adapter']?.status).toBe('blocked');
    const panel = readFileSync(resolve(process.cwd(), 'src/components/booking-ops/ChannelManagerImportPanel.tsx'), 'utf8');
    expect(panel).toContain('channel-live-core-status');
    expect(panel).toContain('channel-live-incremental-sync');
    expect(panel).toContain('channel-live-core-acceptance');
    expect(panel).toContain('Производственный acceptance');
    expect(panel).toContain('Запустить acceptance');
    expect(panel).toContain('channel-live-core-recovery');
  });

  it('still imports a new booking and retries without duplicates', async () => {
    const connection = await initializeChannelManagerConnection(PROPERTY_ID, 'manual', { accountId: ACCOUNT_ID });
    const first = await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    expect(first.status).not.toBe('failed');
    expect(first.counters.imported).toBe(1);
    processInboundBookingRequest.mockClear();
    const second = await runChannelManagerInitialSync({ connectionId: connection.id, snapshot: baseSnapshot() });
    expect(second.status).not.toBe('failed');
    expect(second.counters.imported).toBe(0);
    expect(rows('booking_channel_imported_bookings')).toHaveLength(1);
  });
});


describe('CM-02 provider export reaches canonical Live Core import',()=>{
  it.each(['avito','sutochno','yandex_travel','ostrovok','ozon_travel','bnovo','realtycalendar','travelline'] as const)('%s validates persisted source before using existing import and booking intake',async(source)=>{
    const provider=source==='bnovo'||source==='realtycalendar'||source==='travelline'?source:'other';
    const connection=await initializeChannelManagerConnection(PROPERTY_ID,provider,{accountId:ACCOUNT_ID,cm02SourceId:source});
    const row=rows('booking_channel_manager_connections').find(r=>r.id===connection.id)!;
    row.provider_account_ref='fixture-provider';
    row.metadata.cm02ExternalObjectId='ext-1';
    const cfg={source,accountId:ACCOUNT_ID,connectionId:connection.id,
      providerAccountRef:'fixture-provider',mappings:[{externalObjectId:'ext-1',propertySetupId:PROPERTY_ID}],access:{kind:'normalized_export' as const}};
    const snapshot={format:'asi-normalized-export-v1',source,providerAccountRef:'fixture-provider',
      objects:[{externalObjectId:'ext-1',title:'Лесной дом',city:'Тверь',capacity:4,status:'active'}],
      bookings:[{externalBookingId:'book-1',externalObjectId:'ext-1',checkInDate:'2026-07-10',checkOutDate:'2026-07-12',status:'confirmed',guestCount:2}],
      calendar:[{externalObjectId:'ext-1',date:'2026-07-10',availabilityStatus:'booked'}],
      pricing:[{externalObjectId:'ext-1',date:'2026-07-10',priceMinor:500000,currency:'RUB'}]};
    const denied=await runChannelManagerInitialSync({connectionId:connection.id,providerImport:{config:{...cfg,accountId:'other'},snapshot}});
    expect(denied.status).toBe('failed');
    expect(rows('booking_channel_imported_objects')).toHaveLength(0);
    expect(processInboundBookingRequest).not.toHaveBeenCalled();
    const wrongSource=source==='avito'?'ostrovok':'avito';
    const wrong=await runChannelManagerInitialSync({connectionId:connection.id,providerImport:{
      config:{...cfg,source:wrongSource},snapshot:{...snapshot,source:wrongSource},
    }});
    expect(wrong.status).toBe('failed');
    const foreignMapping=await runChannelManagerInitialSync({connectionId:connection.id,providerImport:{
      config:{...cfg,mappings:[{externalObjectId:'ext-1',propertySetupId:'foreign'}]},snapshot,
    }});
    expect(foreignMapping.status).toBe('failed');
    expect(rows('booking_channel_imported_objects')).toHaveLength(0);
    expect(processInboundBookingRequest).not.toHaveBeenCalled();
    const result=await runChannelManagerInitialSync({connectionId:connection.id,providerImport:{config:cfg,snapshot}});
    expect(result.status).not.toBe('failed');
    expect(rows('booking_channel_imported_objects')).toEqual([expect.objectContaining({external_object_id:source+':ext-1',matched_property_setup_id:PROPERTY_ID})]);
    expect(rows('booking_channel_imported_bookings')).toEqual([expect.objectContaining({external_booking_id:source+':book-1',external_object_id:source+':ext-1'})]);
    expect(rows('booking_channel_calendar_snapshots')).toEqual([expect.objectContaining({external_object_id:source+':ext-1',availability_status:'booked',price_amount:5000,currency:'RUB'}),...(source==='avito'?[expect.objectContaining({external_object_id:'avito:ext-1',date:'2026-07-11',availability_status:'booked'})]:[])]);
  });
});
