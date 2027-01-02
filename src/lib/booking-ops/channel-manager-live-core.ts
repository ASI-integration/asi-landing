/**
 * Channel Manager Live Core — provider-independent read-only sync contract
 * and one-shot initial sync engine. Reuses Access Import + Booking Intake.
 * No real provider APIs, polling, webhooks, or outbound OTA writes.
 */
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readCm02SourceRevision, Cm02NormalizedExportAdapter, cm02ManualRows, cm02StorageProvider, validateCm02Config, type Cm02ImportInput } from './channel-manager-provider-import';
import { supabase } from '@/lib/supabase';
import { cancelReservation, getUnifiedAvailability, restoreReservation } from '@/lib/reservations/ledger';
import {
  assertChannelManagerConnectionScopeCurrent,
  resolveChannelManagerConnectionScope,
  type ChannelManagerCanonicalScope,
} from './channel-manager-scope';
import { updateBookingOpsRecord } from './repository';
import { currentChannelImportWriteFence, withChannelImportWriteFence } from './channel-manager-write-fence';
import { currentImportTransaction } from './channel-import-transaction-context';
import { runSutochnoImportTransaction } from './channel-import-transaction-runtime';
import {
  CHANNEL_PROVIDER_ADAPTERS,
  createBookingFromImportedChannelBooking,
  findSecretPath,
  getChannelImportConflicts,
  getChannelManagerConnectionStatus,
  importChannelBookings,
  importChannelCalendar,
  importChannelObjects,
  replaceChannelCalendarSnapshot,
  listChannelImportRuns,
  listChannelCalendarSnapshots,
  listImportedChannelBookings,
  listImportedChannelObjects,
  reconcileImportedBookings,
  reconcileImportedObjects,
  type ChannelImportConflict,
  type ChannelImportRun,
  type ChannelManagerConnection,
  type ChannelManagerProvider,
  type ManualChannelSnapshot,
  validateManualChannelSnapshot,
} from './channel-manager-access-import';
import { auditChannelImportAvailability } from './availability-overbooking-protection';
import {
  LIVE_CORE_ACCEPTANCE_HARNESS,
} from './channel-manager-live-core-acceptance-constants';
import {
  buildLiveCoreAcceptanceReservationMetadata,
  runWithLiveCoreAcceptanceCreateContext,
} from './channel-manager-live-core-acceptance-context';

// ---------------------------------------------------------------------------
// 1. Provider-independent adapter contract (no credentials / raw secrets)
// ---------------------------------------------------------------------------

export const CHANNEL_LIVE_SYNC_STAGES = [
  'queued',
  'acquire_guard',
  'load_provider_data',
  'load_cursor',
  'load_incremental_batch',
  'import_objects',
  'import_bookings',
  'import_calendar',
  'reconcile_properties',
  'reconcile_bookings',
  'process_bookings',
  'process_booking_changes',
  'audit_availability',
  'commit_cursor',
  'persist_counters',
  'completed',
  'failed',
] as const;
export type ChannelLiveSyncStage = (typeof CHANNEL_LIVE_SYNC_STAGES)[number];

/** Bounded timeout after which a stuck running live sync is recoverable. */
export const STALE_INITIAL_SYNC_TIMEOUT_MS = 30 * 60 * 1000;
export const STALE_LIVE_SYNC_TIMEOUT_MS = STALE_INITIAL_SYNC_TIMEOUT_MS;

export const MAX_INCREMENTAL_BATCH_BYTES = 500_000;
export const MAX_INCREMENTAL_BATCH_ROWS = 200;
export const MAX_CURSOR_CHECKPOINT_CHARS = 512;

export type ChannelLiveCapabilities = {
  listExternalProperties: boolean;
  initialBookingSnapshot: boolean;
  calendarSnapshot: boolean;
  incrementalCursor: boolean;
  webhooks: boolean;
  writePrices: boolean;
  writeAvailability: boolean;
};

export type NormalizedExternalBookingStatus =
  | 'new'
  | 'confirmed'
  | 'cancelled'
  | 'modified'
  | 'restored'
  | 'unknown';

export type ChannelLiveExternalProperty = {
  externalObjectId: string;
  externalListingId?: string | null;
  title?: string | null;
  city?: string | null;
  safeAddressSummary?: string | null;
  capacity?: number | null;
  status?: string;
  propertySetupId?: string | null;
};

export type ChannelLiveBookingChangeKind = 'created' | 'updated' | 'cancelled' | 'restored' | 'unchanged';

export type ChannelLiveExternalBooking = {
  externalBookingId: string;
  /** Only a provider-authoritative monotonic revision; never inferred from local arrival time. */
  externalRevision?: number;
  /** Independent provider-authoritative contact revision. */
  contactRevision?: number;
  /** Internal coverage-only absence; never accepted from a public delta. */
  snapshotAbsent?: true;
  externalObjectId?: string | null;
  guestSafeName?: string | null;
  guestContactRef?: string | null;
  checkInDate?: string | null;
  checkOutDate?: string | null;
  guestCount?: number | null;
  status: NormalizedExternalBookingStatus;
  changeKind: ChannelLiveBookingChangeKind;
};

export type ChannelLiveCalendarDay = {
  externalObjectId: string;
  date: string;
  availabilityStatus?: string;
  minStay?: number | null;
  priceAmount?: number | null;
  currency?: string | null;
};

export type ChannelLiveProviderCursor = {
  stream: 'objects' | 'bookings' | 'calendar' | 'incremental';
  checkpoint: string | null;
  note?: string;
};

export type ChannelLiveSafeError = {
  stage: ChannelLiveSyncStage | string;
  code: string;
  message: string;
  retryable: boolean;
};

export type ChannelLiveAdapterIdentity = {
  provider: ChannelManagerProvider;
  label: string;
  supportsRealApi: boolean;
};

export type ChannelLiveInitialSnapshot = {
  properties: ChannelLiveExternalProperty[];
  bookings: ChannelLiveExternalBooking[];
  calendar: ChannelLiveCalendarDay[];
  pricing: ChannelLiveCalendarDay[];
  cursors: ChannelLiveProviderCursor[];
};

export type ChannelLiveIncrementalBatch = {
  bookings: ChannelLiveExternalBooking[];
  calendar: ChannelLiveCalendarDay[];
  pricing: ChannelLiveCalendarDay[];
  currentCursor: ChannelLiveProviderCursor | null;
  nextCursor: ChannelLiveProviderCursor;
  hasMore: boolean;
};

/** An immutable provider observation and its starting checkpoint. */
export type OfflineSnapshotPage = {
  scope?: string;
  startCheckpoint: string | null;
  digest: string;
  bookings: ChannelLiveExternalBooking[];
  calendar: ChannelLiveCalendarDay[];
  pricing: ChannelLiveCalendarDay[];
};

export function createOfflineSnapshotPage(input: {
  scope?: string;
  startCheckpoint: string | null;
  bookings: ChannelLiveExternalBooking[];
  calendar: ChannelLiveCalendarDay[];
  pricing: ChannelLiveCalendarDay[];
}): OfflineSnapshotPage {
  const byKey = <T>(key: (row: T) => string) => (a: T, b: T) => {
    const left = key(a);
    const right = key(b);
    return left === right ? 0 : left < right ? -1 : 1;
  };
  const bookings = structuredClone(input.bookings).sort(byKey(row => JSON.stringify([row.externalObjectId, row.externalBookingId])));
  const calendarKey = byKey((row: ChannelLiveCalendarDay) => JSON.stringify([row.externalObjectId, row.date]));
  const calendar = structuredClone(input.calendar).sort(calendarKey);
  const pricing = structuredClone(input.pricing).sort(calendarKey);
  // Change-kind describes local observation history, not provider snapshot identity.
  const digest = createHash('sha256').update(stableJsonValue({
    bookings:bookings.map(({changeKind: _changeKind,...row})=>row),calendar,pricing,
  })).digest('hex');
  return {...input,bookings,calendar,pricing,digest};
}

export function offlineSnapshotPageCheckpoint(snapshot: OfflineSnapshotPage): string {
  const transition = createHash('sha256').update(stableJsonValue([snapshot.startCheckpoint, snapshot.digest])).digest('hex');
  return 'snapshot-v3:' + (snapshot.scope ?? 'unscoped') + ':' + transition;
}

export function readOfflineSnapshotPage(snapshot: OfflineSnapshotPage, cursor: ChannelLiveProviderCursor | null, limit?:number): ChannelLiveIncrementalBatch {
  if (limit !== undefined && (!Number.isSafeInteger(limit)||limit<=0)) throw new Error('offline_snapshot_invalid_limit');
  const current=cursor?.checkpoint??null;
  const final=offlineSnapshotPageCheckpoint(snapshot);
  const partialPrefix=final+':offset:';
  let offset=0;
  if(current!==snapshot.startCheckpoint){
    if(!current?.startsWith(partialPrefix))throw new Error('offline_snapshot_continuation_unavailable');
    const suffix=current.slice(partialPrefix.length);
    if(!/^[1-9]\d*$/.test(suffix))throw new Error('offline_snapshot_invalid_cursor');
    offset=Number(suffix);
    if(!Number.isSafeInteger(offset)||offset>=snapshot.bookings.length)throw new Error('offline_snapshot_invalid_cursor');
  }
  const end=Math.min(snapshot.bookings.length,offset+(limit??Math.max(1,snapshot.bookings.length)));
  const hasMore=end<snapshot.bookings.length;
  return {bookings:structuredClone(snapshot.bookings.slice(offset,end)),
    calendar:offset===0?structuredClone(snapshot.calendar):[],
    pricing:offset===0?structuredClone(snapshot.pricing):[],
    currentCursor:cursor,
    nextCursor:{stream:'incremental',checkpoint:hasMore?partialPrefix+end:final},
    hasMore};
}

/**
 * Offline fixtures can share a private durable directory across adapter
 * instances. Both checkpoint history and the chosen successor are immutable.
 * The successor is published before a page can be observed by a caller.
 */
export function createOfflineSnapshotHistory(identity: readonly unknown[], directory?: string) {
  const scope = createHash('sha256').update(stableJsonValue(identity)).digest('hex');
  const prefix = 'snapshot-v3:' + scope + ':';
  const memory = new Map<string, OfflineSnapshotPage>();
  const file = (key: string) => join(directory!, createHash('sha256').update(scope + ':' + key).digest('hex') + '.json');
  const read = async (key: string): Promise<OfflineSnapshotPage | undefined> => {
    if (!directory) return memory.get(key);
    try {
      const row = JSON.parse(await readFile(file(key), 'utf8')) as OfflineSnapshotPage;
      if (row.scope !== scope || createOfflineSnapshotPage(row).digest !== row.digest) {
        throw new Error('offline_snapshot_history_invalid');
      }
      return row;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const publish = async (key: string, snapshot: OfflineSnapshotPage) => {
    if (!directory) {
      if (!memory.has(key)) memory.set(key, snapshot);
      return memory.get(key)!;
    }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = file(key);
    const temporary = target + '.' + randomUUID();
    await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx', flush: true });
    try {
      await link(temporary, target);
      const handle = await open(directory, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
      return snapshot;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const winner = await read(key);
      if (!winner) throw new Error('offline_snapshot_history_unavailable');
      return winner;
    } finally { await unlink(temporary); }
  };
  return {
    async initial(rows: Pick<OfflineSnapshotPage, 'bookings' | 'calendar' | 'pricing'>) {
      const snapshot = createOfflineSnapshotPage({ ...rows, scope, startCheckpoint: null });
      const checkpoint = offlineSnapshotPageCheckpoint(snapshot);
      await publish(checkpoint, snapshot);
      return checkpoint;
    },
    async page(input: { cursor: ChannelLiveProviderCursor | null; limit?: number },
      observe: (previous: ChannelLiveExternalBooking[]) => Promise<Pick<OfflineSnapshotPage, 'bookings' | 'calendar' | 'pricing'>>) {
      const checkpoint = input.cursor?.checkpoint ?? null;
      if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit <= 0))
        throw new Error('offline_snapshot_invalid_limit');
      if (checkpoint && (input.cursor?.stream !== 'incremental' || !checkpoint.startsWith(prefix)))
        throw new Error('offline_snapshot_scope_mismatch');
      const final = checkpoint?.split(':offset:')[0] ?? null;
      const prior = final ? await read(final) : undefined;
      if (final && !prior) throw new Error('offline_snapshot_continuation_unavailable');
      if (checkpoint !== final) return readOfflineSnapshotPage(prior!, input.cursor, input.limit);
      const key = 'after:' + (final ?? '');
      let snapshot = await read(key);
      if (!snapshot) {
        const rows = await observe(structuredClone(prior?.bookings ?? []));
        const candidate = createOfflineSnapshotPage({ ...rows, scope, startCheckpoint: final });
        if (candidate.digest === prior?.digest) {
          return { bookings: [], calendar: [], pricing: [], currentCursor: input.cursor,
            nextCursor: { stream: 'incremental', checkpoint: final }, hasMore: false } satisfies ChannelLiveIncrementalBatch;
        }
        // Persist the continuation target first so a crash after successor
        // publication can still recover every page.
        await publish(offlineSnapshotPageCheckpoint(candidate), candidate);
        snapshot = await publish(key, candidate);
      }
      return readOfflineSnapshotPage(snapshot, input.cursor, input.limit);
    },
  };
}

export type ManualChannelIncrementalDelta = {
  bookings?: Array<Record<string, unknown>>;
  calendar?: Array<Record<string, unknown>>;
  pricing?: Array<Record<string, unknown>>;
  currentCursor?: ChannelLiveProviderCursor | null;
  nextCursor: ChannelLiveProviderCursor;
  hasMore?: boolean;
};

export type ChannelLiveCommittedCursor = {
  stream: 'incremental';
  checkpoint: string;
  batchHash: string; // full sha256 hex
  updatedAt: string;
  sourceRunId: string;
};

export type IncrementalCursorProtocolResult =
  | { kind: 'replay' }
  | { kind: 'advance' };

/** Provider-independent Live Core adapter. Must never carry credentials or secrets. */
export interface ChannelManagerLiveCoreAdapter {
  readonly provider: ChannelManagerProvider;
  readonly capabilities: ChannelLiveCapabilities;
  getIdentity(): ChannelLiveAdapterIdentity;
  listExternalProperties(): Promise<ChannelLiveExternalProperty[]>;
  fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]>;
  fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]>;
  fetchPricingSnapshot?(): Promise<ChannelLiveCalendarDay[]>;
  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus;
  classifyBookingChange(previousStatus: string | null | undefined, next: NormalizedExternalBookingStatus): ChannelLiveBookingChangeKind;
  getProviderCursorPlaceholder(): ChannelLiveProviderCursor[];
  loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot>;
  /** Optional: present only when incremental capability is enabled for the adapter. */
  loadIncrementalBatch?(input: {
    cursor: ChannelLiveProviderCursor | null;
    limit?: number;
  }): Promise<ChannelLiveIncrementalBatch>;
  /** Explicit read aliases used by the offline completeness circuit. */
  readBookings(): Promise<ChannelLiveExternalBooking[]>;
  readCalendar(): Promise<ChannelLiveCalendarDay[]>;
  readRates(): Promise<ChannelLiveCalendarDay[]>;
  /**
   * Outbound price write. Live Core Phase 1 always rejects with `writes_disabled`.
   * Real OTA publication requires a separate owner admission.
   */
  writePrices(input?: unknown): Promise<never>;
  /**
   * Outbound availability write. Live Core Phase 1 always rejects with `writes_disabled`.
   * Real OTA publication requires a separate owner admission.
   */
  writeAvailability(input?: unknown): Promise<never>;
}

export const CHANNEL_MANAGER_WRITES_DISABLED_CODE = 'writes_disabled' as const;

export async function rejectLiveCoreOutboundWrite(kind: 'prices' | 'availability'): Promise<never> {
  throw Object.assign(
    new Error(`Live Core ${kind} write is disabled until a separate live-pilot admission.`),
    { code: CHANNEL_MANAGER_WRITES_DISABLED_CODE },
  );
}

export const MANUAL_LIVE_CAPABILITIES: ChannelLiveCapabilities = {
  listExternalProperties: true,
  initialBookingSnapshot: true,
  calendarSnapshot: true,
  incrementalCursor: false,
  webhooks: false,
  writePrices: false,
  writeAvailability: false,
};

export const MANUAL_INCREMENTAL_LIVE_CAPABILITIES: ChannelLiveCapabilities = {
  ...MANUAL_LIVE_CAPABILITIES,
  incrementalCursor: true,
};

const LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER =
  'Миграция Channel Manager Live Incremental Sync ещё не применена. Incremental sync недоступен.';
const LIVE_CORE_RECONCILIATION_MIGRATION_BLOCKER =
  'Миграция Channel Manager Reconciliation & Recovery ещё не применена. Сверка недоступна.';
const LIVE_CORE_SCOPE_GUARD_MIGRATION_BLOCKER =
  'Миграция Channel Manager canonical scope guard ещё не применена. Live sync недоступен.';

const SECRET_VALUE_RE = /(?:bearer\s+[a-z0-9._~+/=-]{8,}|(?:password|пароль|token|api[_-]?key|secret)\s*[:=]\s*\S+)/iu;
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';
const SCHEMA_STATE_TTL_MS = 30_000;
const SCHEMA_STATE_FAILURE_TTL_MS = 5_000;
const LIVE_CORE_MIGRATION_BLOCKER = 'Миграция Channel Manager Live Core ещё не применена. Initial sync недоступен.';

export type ChannelLiveCoreSchemaState = {
  schemaVersion: number;
  initialSyncTypeReady: boolean;
  incrementalSyncTypeReady: boolean;
  atomicRunningGuardReady: boolean;
  atomicLiveSyncGuardReady: boolean;
  cursorStorageReady: boolean;
  atomicCommitRpcReady: boolean;
  replayFinalizeRpcReady: boolean;
  scopedConnectionWritesReady: boolean;
  /** Initial+Incremental ready. Must NOT require reconciliation migration. */
  ready: boolean;
  reconciliationTypeReady: boolean;
  reconciliationTablesReady: boolean;
  reconciliationGuardReady: boolean;
  reconciliationFinalizeRpcReady: boolean;
  reconciliationReady: boolean;
  blocker: string | null;
};

export type ChannelLiveSyncImportType = 'initial_sync' | 'incremental_sync' | 'reconciliation_recovery';

export type IncrementalConnectionScope = ChannelManagerCanonicalScope;

/** Test override for schema readiness. null = probe live via RPC. */
let schemaStateOverride: ChannelLiveCoreSchemaState | null = null;
let schemaStateCache: { at: number; state: ChannelLiveCoreSchemaState } | null = null;

export function clearChannelLiveCoreSchemaStateCache(): void {
  schemaStateCache = null;
}

function emptyReconciliationFlags(): Pick<
  ChannelLiveCoreSchemaState,
  | 'reconciliationTypeReady'
  | 'reconciliationTablesReady'
  | 'reconciliationGuardReady'
  | 'reconciliationFinalizeRpcReady'
  | 'reconciliationReady'
> {
  return {
    reconciliationTypeReady: false,
    reconciliationTablesReady: false,
    reconciliationGuardReady: false,
    reconciliationFinalizeRpcReady: false,
    reconciliationReady: false,
  };
}

export function setChannelLiveCoreSchemaStateOverride(
  state: (Partial<ChannelLiveCoreSchemaState> & Pick<ChannelLiveCoreSchemaState, 'ready'>) | null,
): void {
  if (state == null) {
    schemaStateOverride = null;
  } else {
    const atomicLiveSyncGuardReady = state.atomicLiveSyncGuardReady === true
      || state.atomicRunningGuardReady === true;
    const reconciliationTypeReady = state.reconciliationTypeReady === true;
    const reconciliationTablesReady = state.reconciliationTablesReady === true;
    const reconciliationGuardReady = state.reconciliationGuardReady === true;
    const reconciliationFinalizeRpcReady = state.reconciliationFinalizeRpcReady === true;
    const reconciliationReady = state.reconciliationReady === true
      || (
        reconciliationTypeReady
        && reconciliationTablesReady
        && reconciliationGuardReady
        && reconciliationFinalizeRpcReady
        && state.ready === true
      );
    schemaStateOverride = {
      schemaVersion: Number(state.schemaVersion ?? 0) || 0,
      initialSyncTypeReady: state.initialSyncTypeReady === true,
      incrementalSyncTypeReady: state.incrementalSyncTypeReady === true,
      atomicRunningGuardReady: atomicLiveSyncGuardReady,
      atomicLiveSyncGuardReady,
      cursorStorageReady: state.cursorStorageReady === true,
      atomicCommitRpcReady: state.atomicCommitRpcReady === true,
      replayFinalizeRpcReady: state.replayFinalizeRpcReady === true,
      scopedConnectionWritesReady: state.scopedConnectionWritesReady === true,
      ready: state.ready === true,
      reconciliationTypeReady,
      reconciliationTablesReady,
      reconciliationGuardReady,
      reconciliationFinalizeRpcReady,
      reconciliationReady,
      blocker: state.blocker ?? null,
    };
  }
  schemaStateCache = null;
}

/** @deprecated Prefer setChannelLiveCoreSchemaStateOverride for partial readiness cases. */
export function setChannelLiveCoreSchemaReadyOverride(value: boolean | null): void {
  if (value === null) {
    schemaStateOverride = null;
  } else if (value) {
    schemaStateOverride = {
      schemaVersion: 3,
      initialSyncTypeReady: true,
      incrementalSyncTypeReady: true,
      atomicRunningGuardReady: true,
      atomicLiveSyncGuardReady: true,
      cursorStorageReady: true,
      atomicCommitRpcReady: true,
      replayFinalizeRpcReady: true,
      scopedConnectionWritesReady: true,
      ready: true,
      reconciliationTypeReady: true,
      reconciliationTablesReady: true,
      reconciliationGuardReady: true,
      reconciliationFinalizeRpcReady: true,
      reconciliationReady: true,
      blocker: null,
    };
  } else {
    schemaStateOverride = {
      schemaVersion: 0,
      initialSyncTypeReady: false,
      incrementalSyncTypeReady: false,
      atomicRunningGuardReady: false,
      atomicLiveSyncGuardReady: false,
      cursorStorageReady: false,
      atomicCommitRpcReady: false,
      replayFinalizeRpcReady: false,
      scopedConnectionWritesReady: false,
      ready: false,
      ...emptyReconciliationFlags(),
      blocker: LIVE_CORE_MIGRATION_BLOCKER,
    };
  }
  schemaStateCache = null;
}

function schemaStateFromRpcPayload(data: unknown): ChannelLiveCoreSchemaState {
  const row = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  const schemaVersion = Number(row.schemaVersion ?? 1) || 0;
  const initialSyncTypeReady = row.initialSyncTypeReady === true;
  const incrementalSyncTypeReady = row.incrementalSyncTypeReady === true;
  const atomicLiveSyncGuardReady = row.atomicLiveSyncGuardReady === true
    || row.atomicRunningGuardReady === true;
  const atomicRunningGuardReady = atomicLiveSyncGuardReady;
  const cursorStorageReady = row.cursorStorageReady === true;
  const atomicCommitRpcReady = row.atomicCommitRpcReady === true;
  const replayFinalizeRpcReady = row.replayFinalizeRpcReady === true;
  const scopedConnectionWritesReady = row.scopedConnectionWritesReady === true;
  const reconciliationTypeReady = row.reconciliationTypeReady === true;
  const reconciliationTablesReady = row.reconciliationTablesReady === true;
  const reconciliationGuardReady = row.reconciliationGuardReady === true;
  const reconciliationFinalizeRpcReady = row.reconciliationFinalizeRpcReady === true;
  const incrementalComplete = initialSyncTypeReady
    && incrementalSyncTypeReady
    && atomicLiveSyncGuardReady
    && cursorStorageReady
    && atomicCommitRpcReady
    && replayFinalizeRpcReady;
  const v2Complete = schemaVersion >= 2 && incrementalComplete;
  const v1Complete = schemaVersion < 2
    && initialSyncTypeReady
    && atomicRunningGuardReady;
  // ready = Initial+Incremental only; reconciliation is a separate gate.
  const ready = row.ready === false
    ? false
    : (schemaVersion >= 2 ? v2Complete : v1Complete);
  const reconciliationReady = row.reconciliationReady === true
    || (
      ready
      && reconciliationTypeReady
      && reconciliationTablesReady
      && reconciliationGuardReady
      && reconciliationFinalizeRpcReady
    );
  let blocker: string | null = null;
  if (!ready) {
    if (schemaVersion >= 2) {
      if (
        !incrementalSyncTypeReady
        || !cursorStorageReady
        || !atomicLiveSyncGuardReady
        || !atomicCommitRpcReady
        || !replayFinalizeRpcReady
      ) {
        blocker = LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER;
      } else if (!initialSyncTypeReady) {
        blocker = LIVE_CORE_MIGRATION_BLOCKER;
      } else {
        blocker = LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER;
      }
    } else if (!initialSyncTypeReady && !atomicRunningGuardReady) {
      blocker = LIVE_CORE_MIGRATION_BLOCKER;
    } else if (!initialSyncTypeReady) {
      blocker = 'Миграция Live Core неполная: отсутствует разрешение import_type=initial_sync.';
    } else {
      blocker = 'Миграция Live Core неполная: отсутствует atomic running-run guard index.';
    }
  }
  return {
    schemaVersion,
    initialSyncTypeReady,
    incrementalSyncTypeReady,
    atomicRunningGuardReady,
    atomicLiveSyncGuardReady,
    cursorStorageReady,
    atomicCommitRpcReady,
    replayFinalizeRpcReady,
    scopedConnectionWritesReady,
    ready,
    reconciliationTypeReady,
    reconciliationTablesReady,
    reconciliationGuardReady,
    reconciliationFinalizeRpcReady,
    reconciliationReady,
    blocker,
  };
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function nullableText(value: unknown): string | null {
  return text(value) || null;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeDate(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.valueOf()) ? null : parsed.toISOString().slice(0, 10);
}

export function redactLiveCoreErrorMessage(message: unknown): string {
  let safe = text(message).slice(0, 500) || 'Неизвестная ошибка синхронизации.';
  safe = safe.replace(SECRET_VALUE_RE, '[redacted]');
  if (findSecretPath({ message: safe })) {
    return 'Ошибка синхронизации (детали скрыты: возможны секреты).';
  }
  return safe;
}

export function toChannelLiveSafeError(stage: ChannelLiveSyncStage | string, error: unknown, code = 'sync_failed'): ChannelLiveSafeError {
  return {
    stage,
    code,
    message: redactLiveCoreErrorMessage(error instanceof Error ? error.message : error),
    retryable: true,
  };
}

export function normalizeExternalBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
  const value = text(raw).toLowerCase();
  if (['new', 'created', 'pending'].includes(value)) return 'new';
  if (['confirmed', 'active', 'booked', 'ok'].includes(value)) return 'confirmed';
  if (['cancelled', 'canceled', 'void'].includes(value)) return 'cancelled';
  if (['modified', 'updated', 'changed'].includes(value)) return 'modified';
  if (['restored', 'reactivated', 'reopened'].includes(value)) return 'restored';
  return 'unknown';
}

export function classifyBookingChange(
  previousStatus: string | null | undefined,
  next: NormalizedExternalBookingStatus,
): ChannelLiveBookingChangeKind {
  const prev = normalizeExternalBookingStatus(previousStatus ?? 'unknown');
  if (next === 'cancelled' && prev !== 'cancelled') return 'cancelled';
  if (next === 'restored' || (prev === 'cancelled' && next !== 'cancelled')) return 'restored';
  if (prev === 'unknown' && next !== 'cancelled') return 'created';
  if (next === 'modified' || next === 'confirmed' || next === 'new') return 'updated';
  if (next === prev) return 'unchanged';
  return 'updated';
}

export function resolveChannelLiveSyncFinalStatus(
  counters: ChannelLiveSyncCounters,
  warnings: ChannelImportConflict[],
): 'completed' | 'completed_with_warnings' | 'failed' {
  const hasBlocker = warnings.some((item) => item.severity === 'blocker') || counters.failed > 0;
  if (hasBlocker) return 'failed';
  if (warnings.length > 0) return 'completed_with_warnings';
  return 'completed';
}

function isUniqueViolation(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === UNIQUE_VIOLATION || /duplicate key|unique constraint/i.test(text(error.message));
}

function isInitialSyncTypeRejected(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const message = text(error.message);
  return error.code === CHECK_VIOLATION
    || (/import_type|initial_sync|incremental_sync|reconciliation_recovery|check constraint/i.test(message) && /violat|fail|reject/i.test(message));
}

function propertyToRow(property: ChannelLiveExternalProperty): Record<string, unknown> {
  return {
    external_object_id: property.externalObjectId,
    external_listing_id: property.externalListingId ?? null,
    title: property.title ?? null,
    city: property.city ?? null,
    safe_address_summary: property.safeAddressSummary ?? null,
    capacity: property.capacity ?? null,
    status: property.status ?? 'unknown',
    property_setup_id: property.propertySetupId ?? null,
  };
}

function bookingToRow(booking: ChannelLiveExternalBooking): Record<string, unknown> {
  return {
    external_booking_id: booking.externalBookingId,
    external_object_id: booking.externalObjectId ?? null,
    guest_safe_name: booking.guestSafeName ?? null,
    guest_contact_ref: booking.guestContactRef ?? null,
    checkin_date: booking.checkInDate ?? null,
    checkout_date: booking.checkOutDate ?? null,
    guest_count: booking.guestCount ?? null,
    status: booking.status === 'restored' ? 'confirmed' : booking.status,
    source_status: booking.status,
    ...(booking.externalRevision!==undefined?{external_revision:booking.externalRevision}:{}),
    ...(booking.contactRevision!==undefined?{contact_revision:booking.contactRevision}:{}),
    ...(booking.snapshotAbsent?{snapshot_absent:true}:{}),
    change_kind: booking.changeKind,
  };
}

function calendarToRow(day: ChannelLiveCalendarDay): Record<string, unknown> {
  return {
    external_object_id: day.externalObjectId,
    date: day.date,
    availability_status: day.availabilityStatus ?? 'unknown',
    min_stay: day.minStay ?? null,
    price_amount: day.priceAmount ?? null,
    currency: day.currency ?? null,
  };
}

function cursorPlaceholder(): ChannelLiveProviderCursor[] {
  return [
    { stream: 'objects', checkpoint: null, note: 'Initial sync only; durable incremental cursor lives in connection.metadata.incrementalCursor.' },
    { stream: 'bookings', checkpoint: null, note: 'Initial sync only; durable incremental cursor lives in connection.metadata.incrementalCursor.' },
    { stream: 'calendar', checkpoint: null, note: 'Initial sync only; durable incremental cursor lives in connection.metadata.incrementalCursor.' },
    { stream: 'incremental', checkpoint: null, note: 'Polling/webhooks not implemented; manual incremental delta uses committed cursor.' },
  ];
}

function stableJsonValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableJsonValue(item)).join(',')}]`;
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJsonValue(row[key])}`).join(',')}}`;
}

export function hashCursorCheckpoint(checkpoint: string): string {
  return createHash('sha256').update(checkpoint).digest('hex').slice(0, 16);
}

export function computeIncrementalBatchHash(batch: ChannelLiveIncrementalBatch): string {
  const bookings = [...batch.bookings]
    .map((item) => ({
      changeKind: item.changeKind,
      ...(item.snapshotAbsent?{snapshotAbsent:true}:{}),
      checkInDate: item.checkInDate ?? null,
      checkOutDate: item.checkOutDate ?? null,
      externalBookingId: item.externalBookingId,
      ...(item.externalRevision!==undefined?{externalRevision:item.externalRevision}:{}),
      ...(item.contactRevision!==undefined?{contactRevision:item.contactRevision}:{}),
      externalObjectId: item.externalObjectId ?? null,
      guestContactRef: item.guestContactRef ?? null,
      guestCount: item.guestCount ?? null,
      guestSafeName: item.guestSafeName ?? null,
      status: item.status,
    }))
    .sort((left, right) => left.externalBookingId.localeCompare(right.externalBookingId));
  const calendar = [...batch.calendar]
    .map((item) => ({
      availabilityStatus: item.availabilityStatus ?? null,
      currency: item.currency ?? null,
      date: item.date,
      externalObjectId: item.externalObjectId,
      minStay: item.minStay ?? null,
      priceAmount: item.priceAmount ?? null,
    }))
    .sort((left, right) => (
      `${left.externalObjectId}\0${left.date}`.localeCompare(`${right.externalObjectId}\0${right.date}`)
    ));
  const pricing = [...batch.pricing]
    .map((item) => ({
      availabilityStatus: item.availabilityStatus ?? null,
      currency: item.currency ?? null,
      date: item.date,
      externalObjectId: item.externalObjectId,
      minStay: item.minStay ?? null,
      priceAmount: item.priceAmount ?? null,
    }))
    .sort((left, right) => (
      `${left.externalObjectId}\0${left.date}`.localeCompare(`${right.externalObjectId}\0${right.date}`)
    ));
  const payload = {
    bookings,
    calendar,
    currentCursor: batch.currentCursor
      ? { checkpoint: batch.currentCursor.checkpoint, stream: batch.currentCursor.stream }
      : null,
    hasMore: batch.hasMore === true,
    nextCursor: {
      checkpoint: batch.nextCursor.checkpoint,
      stream: batch.nextCursor.stream,
    },
    pricing,
  };
  return createHash('sha256').update(stableJsonValue(payload)).digest('hex');
}

export function assertFailClosedIncrementalCursorProtocol(
  committed: ChannelLiveCommittedCursor | null,
  batch: ChannelLiveIncrementalBatch,
): IncrementalCursorProtocolResult {
  const nextCheckpoint = text(batch.nextCursor?.checkpoint);
  if (!nextCheckpoint) {
    throw Object.assign(new Error('nextCursor обязателен и должен содержать checkpoint.'), {
      code: 'cursor_protocol_violation',
    });
  }

  if (!committed) {
    if (batch.currentCursor != null) {
      throw Object.assign(
        new Error('currentCursor должен быть null при первом incremental batch.'),
        { code: 'cursor_protocol_violation' },
      );
    }
    return { kind: 'advance' };
  }

  if (nextCheckpoint === committed.checkpoint) {
    const batchHash = computeIncrementalBatchHash(batch);
    const committedHash = text(committed.batchHash);
    if (committedHash && batchHash === committedHash) {
      return { kind: 'replay' };
    }
    throw Object.assign(
      new Error('Повторный nextCursor с другим содержимым batch (cursor_replay_mismatch).'),
      { code: 'cursor_replay_mismatch' },
    );
  }

  const currentCheckpoint = text(batch.currentCursor?.checkpoint);
  if (!batch.currentCursor || !currentCheckpoint) {
    throw Object.assign(
      new Error('После первого commit нужен currentCursor, совпадающий с committed checkpoint.'),
      { code: 'cursor_protocol_violation' },
    );
  }
  if (currentCheckpoint !== committed.checkpoint) {
    throw Object.assign(
      new Error('currentCursor не совпадает с последним committed cursor.'),
      { code: 'cursor_protocol_violation' },
    );
  }
  if (currentCheckpoint === nextCheckpoint) {
    throw Object.assign(
      new Error('currentCursor и nextCursor не должны совпадать для нового batch.'),
      { code: 'cursor_protocol_violation' },
    );
  }
  return { kind: 'advance' };
}

export function buildSafeIncrementalCursorMetadata(input: {
  cursorPresent: boolean;
  cursorCheckpointHash?: string | null;
  currentCursorHash?: string | null;
  nextCursorHash?: string | null;
  hasMore?: boolean;
  sourceRunId?: string | null;
  updatedAt?: string | null;
  replayed?: boolean;
  batchHashPrefix?: string | null;
}): Record<string, unknown> {
  return {
    cursorPresent: input.cursorPresent === true,
    cursorCheckpointHash: input.cursorCheckpointHash ?? null,
    currentCursorHash: input.currentCursorHash ?? null,
    nextCursorHash: input.nextCursorHash ?? null,
    hasMore: input.hasMore === true,
    sourceRunId: input.sourceRunId ?? null,
    updatedAt: input.updatedAt ?? null,
    replayed: input.replayed === true,
    ...(input.batchHashPrefix ? { batchHashPrefix: input.batchHashPrefix } : {}),
  };
}

export function toSafeIncrementalRunSummary(run: ChannelImportRun): SafeIncrementalRunSummary {
  return {
    id: run.id,
    status: run.status,
    importType: run.importType,
    stage: text(run.metadata?.liveCoreStage) || null,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    counters: readCounters(run.metadata),
    safeError: (run.metadata?.safeError as ChannelLiveSafeError | undefined) ?? null,
  };
}

function dedupeIncrementalRowsByKey<T>(
  items: T[],
  keyOf: (item: T) => string,
  label: string,
): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    if (stableJsonValue(existing) !== stableJsonValue(item)) {
      throw new Error(`Конфликт дубликатов в ${label}: ${key}`);
    }
  }
  return [...byKey.values()];
}

export function validateChannelLiveProviderCursor(
  value: unknown,
  options?: { requiredCheckpoint?: boolean },
): ChannelLiveProviderCursor | null {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Курсор указан в неверном формате.');
  }
  const row = value as Record<string, unknown>;
  const stream = text(row.stream) || 'incremental';
  if (stream !== 'incremental' && stream !== 'objects' && stream !== 'bookings' && stream !== 'calendar') {
    throw new Error('Недопустимый поток курсора.');
  }
  const checkpointRaw = row.checkpoint == null ? null : text(row.checkpoint);
  if (checkpointRaw && checkpointRaw.length > MAX_CURSOR_CHECKPOINT_CHARS) {
    throw new Error(`Checkpoint курсора слишком длинный (макс. ${MAX_CURSOR_CHECKPOINT_CHARS}).`);
  }
  if (options?.requiredCheckpoint && !checkpointRaw) {
    throw new Error('Для nextCursor нужен непустой checkpoint.');
  }
  if (findSecretPath(row)) {
    throw new Error('Пароли, токены и другие секреты нельзя передавать в курсоре.');
  }
  return {
    stream: stream as ChannelLiveProviderCursor['stream'],
    checkpoint: checkpointRaw,
    note: nullableText(row.note) ?? undefined,
  };
}

export function validateManualChannelIncrementalDelta(
  delta: ManualChannelIncrementalDelta,
  options?: {trustedContactRevisions?:boolean},
): ChannelLiveIncrementalBatch {
  if (!delta || typeof delta !== 'object') {
    throw new Error('Нужен нормализованный incremental delta JSON.');
  }
  if (findSecretPath(delta)) {
    throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');
  }
  const size = Buffer.byteLength(JSON.stringify(delta), 'utf8');
  if (size > MAX_INCREMENTAL_BATCH_BYTES) {
    throw new Error(`Incremental batch слишком большой. Максимальный размер — ${MAX_INCREMENTAL_BATCH_BYTES} байт.`);
  }
  const bookingsRaw = Array.isArray(delta.bookings) ? delta.bookings : [];
  const calendarRaw = Array.isArray(delta.calendar) ? delta.calendar : [];
  const pricingRaw = Array.isArray(delta.pricing) ? delta.pricing : [];
  if (
    bookingsRaw.length > MAX_INCREMENTAL_BATCH_ROWS
    || calendarRaw.length > MAX_INCREMENTAL_BATCH_ROWS
    || pricingRaw.length > MAX_INCREMENTAL_BATCH_ROWS
  ) {
    throw new Error(`В одном разделе incremental batch должно быть не более ${MAX_INCREMENTAL_BATCH_ROWS} строк.`);
  }

  const nextCursor = validateChannelLiveProviderCursor(delta.nextCursor, { requiredCheckpoint: true });
  if (!nextCursor || nextCursor.stream !== 'incremental' || !nextCursor.checkpoint) {
    throw new Error('nextCursor обязателен и должен содержать stream=incremental и checkpoint.');
  }
  const currentCursor = validateChannelLiveProviderCursor(delta.currentCursor ?? null);

  const bookings = dedupeIncrementalRowsByKey(
    bookingsRaw.map((item) => {
      const status = normalizeExternalBookingStatus(options?.trustedContactRevisions&&item.source_status==='restored'?'restored':item.status);
      const explicitKind = text(item.changeKind ?? item.change_kind).toLowerCase();
      const changeKind = (
        ['created', 'updated', 'cancelled', 'restored', 'unchanged'] as const
      ).includes(explicitKind as ChannelLiveBookingChangeKind)
        ? explicitKind as ChannelLiveBookingChangeKind
        : classifyBookingChange(nullableText(item.previous_status ?? item.previousStatus), status);
      const externalRevision=options?.trustedContactRevisions?item.external_revision:undefined;
      if(externalRevision!==undefined&&(typeof externalRevision!=='number'||!Number.isSafeInteger(externalRevision)||externalRevision<1))throw Error('invalid_external_revision');
      const contactRevision=options?.trustedContactRevisions?item.contact_revision:undefined;
      if(contactRevision!==undefined&&(typeof contactRevision!=='number'||!Number.isSafeInteger(contactRevision)||contactRevision<1))throw Error('invalid_contact_revision');
      return {
        ...(options?.trustedContactRevisions&&item.snapshot_absent===true?{snapshotAbsent:true as const}:{}),
        ...(externalRevision!==undefined?{externalRevision:externalRevision as number}:{}),
        ...(contactRevision!==undefined?{contactRevision:contactRevision as number}:{}),
        externalBookingId: text(item.external_booking_id ?? item.externalBookingId ?? item.id),
        externalObjectId: nullableText(item.external_object_id ?? item.externalObjectId),
        guestSafeName: nullableText(item.guest_safe_name ?? item.guestName),
        guestContactRef: nullableText(item.guest_contact_ref ?? item.guestContactRef),
        checkInDate: normalizeDate(item.checkin_date ?? item.checkIn),
        checkOutDate: normalizeDate(item.checkout_date ?? item.checkOut),
        guestCount: numberOrNull(item.guest_count ?? item.guestCount),
        status,
        changeKind,
      };
    }).filter((item) => item.externalBookingId),
    (item) => item.externalBookingId,
    'bookings',
  );
  const calendar = dedupeIncrementalRowsByKey(
    calendarRaw.map((item) => ({
      externalObjectId: text(item.external_object_id ?? item.externalObjectId ?? item.object_id),
      date: normalizeDate(item.date) ?? '',
      availabilityStatus: text(item.availability_status ?? item.availability) || 'unknown',
      minStay: numberOrNull(item.min_stay ?? item.minStay),
      priceAmount: numberOrNull(item.price_amount ?? item.price),
      currency: nullableText(item.currency),
    })).filter((item) => item.externalObjectId && item.date),
    (item) => `${item.externalObjectId}\0${item.date}`,
    'calendar',
  );
  const pricing = dedupeIncrementalRowsByKey(
    pricingRaw.map((item) => ({
      externalObjectId: text(item.external_object_id ?? item.externalObjectId ?? item.object_id),
      date: normalizeDate(item.date) ?? '',
      availabilityStatus: text(item.availability_status ?? item.availability) || 'unknown',
      minStay: numberOrNull(item.min_stay ?? item.minStay),
      priceAmount: numberOrNull(item.price_amount ?? item.price),
      currency: nullableText(item.currency),
    })).filter((item) => item.externalObjectId && item.date),
    (item) => `${item.externalObjectId}\0${item.date}`,
    'pricing',
  );

  return {
    bookings,
    calendar,
    pricing,
    currentCursor,
    nextCursor,
    hasMore: delta.hasMore === true,
  };
}

// ---------------------------------------------------------------------------
// 2. Manual JSON reference adapter + reuse of already-imported rows
// ---------------------------------------------------------------------------

export class ManualChannelLiveCoreAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider: ChannelManagerProvider = 'manual';
  readonly capabilities = MANUAL_LIVE_CAPABILITIES;
  private readonly snapshot: Required<ManualChannelSnapshot>;

  constructor(snapshot: ManualChannelSnapshot) {
    this.snapshot = validateManualChannelSnapshot(snapshot);
  }

  getIdentity(): ChannelLiveAdapterIdentity {
    return { provider: 'manual', label: 'Ручной снимок JSON', supportsRealApi: false };
  }

  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
    return normalizeExternalBookingStatus(raw);
  }

  classifyBookingChange(previousStatus: string | null | undefined, next: NormalizedExternalBookingStatus): ChannelLiveBookingChangeKind {
    return classifyBookingChange(previousStatus, next);
  }

  getProviderCursorPlaceholder(): ChannelLiveProviderCursor[] {
    return cursorPlaceholder();
  }

  async listExternalProperties(): Promise<ChannelLiveExternalProperty[]> {
    return this.snapshot.objects.map((item) => ({
      externalObjectId: text(item.external_object_id ?? item.externalObjectId ?? item.id),
      externalListingId: nullableText(item.external_listing_id ?? item.externalListingId),
      title: nullableText(item.title ?? item.name),
      city: nullableText(item.city),
      safeAddressSummary: nullableText(item.safe_address_summary ?? item.safeAddressSummary ?? item.address),
      capacity: numberOrNull(item.capacity ?? item.guest_capacity),
      status: text(item.status) || 'unknown',
      propertySetupId: nullableText(item.property_setup_id ?? item.propertySetupId),
    })).filter((item) => item.externalObjectId);
  }

  async fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    return this.snapshot.bookings.map((item) => {
      const status = this.normalizeBookingStatus(item.status);
      return {
        externalBookingId: text(item.external_booking_id ?? item.externalBookingId ?? item.id),
        externalObjectId: nullableText(item.external_object_id ?? item.externalObjectId),
        guestSafeName: nullableText(item.guest_safe_name ?? item.guestName),
        guestContactRef: nullableText(item.guest_contact_ref ?? item.guestContactRef),
        checkInDate: normalizeDate(item.checkin_date ?? item.checkIn),
        checkOutDate: normalizeDate(item.checkout_date ?? item.checkOut),
        guestCount: numberOrNull(item.guest_count ?? item.guestCount),
        status,
        changeKind: this.classifyBookingChange(null, status),
      };
    }).filter((item) => item.externalBookingId);
  }

  async fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return this.snapshot.calendar.map((item) => ({
      externalObjectId: text(item.external_object_id ?? item.externalObjectId ?? item.object_id),
      date: normalizeDate(item.date) ?? '',
      availabilityStatus: text(item.availability_status ?? item.availability) || 'unknown',
      minStay: numberOrNull(item.min_stay ?? item.minStay),
      priceAmount: numberOrNull(item.price_amount ?? item.price),
      currency: nullableText(item.currency),
    })).filter((item) => item.externalObjectId && item.date);
  }

  async fetchPricingSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return this.snapshot.pricing.map((item) => ({
      externalObjectId: text(item.external_object_id ?? item.externalObjectId ?? item.object_id),
      date: normalizeDate(item.date) ?? '',
      availabilityStatus: text(item.availability_status ?? item.availability) || 'unknown',
      minStay: numberOrNull(item.min_stay ?? item.minStay),
      priceAmount: numberOrNull(item.price_amount ?? item.price),
      currency: nullableText(item.currency),
    })).filter((item) => item.externalObjectId && item.date);
  }

  async loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    const [properties, bookings, calendar, pricing] = await Promise.all([
      this.listExternalProperties(),
      this.fetchInitialBookingSnapshot(),
      this.fetchCalendarSnapshot(),
      this.fetchPricingSnapshot(),
    ]);
    return { properties, bookings, calendar, pricing, cursors: this.getProviderCursorPlaceholder() };
  }

  async readBookings(): Promise<ChannelLiveExternalBooking[]> {
    return this.fetchInitialBookingSnapshot();
  }

  async readCalendar(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchCalendarSnapshot();
  }

  async readRates(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchPricingSnapshot();
  }

  async writePrices(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('prices');
  }

  async writeAvailability(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('availability');
  }
}

/** Manual normalized incremental delta adapter — enabled only when an explicit delta is supplied. */
export class ManualChannelLiveIncrementalAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider: ChannelManagerProvider = 'manual';
  readonly capabilities = MANUAL_INCREMENTAL_LIVE_CAPABILITIES;
  private readonly batch: ChannelLiveIncrementalBatch;

  constructor(delta: ManualChannelIncrementalDelta) {
    this.batch = validateManualChannelIncrementalDelta(delta);
  }

  getIdentity(): ChannelLiveAdapterIdentity {
    return { provider: 'manual', label: 'Ручной incremental delta JSON', supportsRealApi: false };
  }

  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
    return normalizeExternalBookingStatus(raw);
  }

  classifyBookingChange(previousStatus: string | null | undefined, next: NormalizedExternalBookingStatus): ChannelLiveBookingChangeKind {
    return classifyBookingChange(previousStatus, next);
  }

  getProviderCursorPlaceholder(): ChannelLiveProviderCursor[] {
    return [{
      stream: 'incremental',
      checkpoint: null,
      note: 'Manual incremental reference cursor (not a real provider API).',
    }];
  }

  async listExternalProperties(): Promise<ChannelLiveExternalProperty[]> {
    return [];
  }

  async fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    return this.batch.bookings;
  }

  async fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return this.batch.calendar;
  }

  async fetchPricingSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return this.batch.pricing;
  }

  async loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    throw new Error('Manual incremental adapter не выполняет Initial Sync. Передайте delta в runChannelManagerIncrementalSync.');
  }

  async loadIncrementalBatch(input: {
    cursor: ChannelLiveProviderCursor | null;
    limit?: number;
  }): Promise<ChannelLiveIncrementalBatch> {
    const limit = Math.min(
      Math.max(1, Number(input.limit ?? MAX_INCREMENTAL_BATCH_ROWS) || MAX_INCREMENTAL_BATCH_ROWS),
      MAX_INCREMENTAL_BATCH_ROWS,
    );
    if (this.batch.bookings.length > limit
      || this.batch.calendar.length > limit
      || this.batch.pricing.length > limit) {
      throw new Error(`Incremental batch превышает limit=${limit}.`);
    }
    // Soft defensive check only — fail-closed protocol is enforced in the runner
    // before side effects (including true replay detection).
    const committed = input.cursor?.checkpoint ?? null;
    const expected = this.batch.currentCursor?.checkpoint ?? null;
    if (committed && expected && committed !== expected) {
      throw new Error('currentCursor delta не совпадает с последним committed cursor.');
    }
    return {
      ...this.batch,
      bookings: this.batch.bookings.slice(0, limit),
      calendar: this.batch.calendar.slice(0, limit),
      pricing: this.batch.pricing.slice(0, limit),
    };
  }

  async readBookings(): Promise<ChannelLiveExternalBooking[]> {
    return this.batch.bookings;
  }

  async readCalendar(): Promise<ChannelLiveCalendarDay[]> {
    return this.batch.calendar;
  }

  async readRates(): Promise<ChannelLiveCalendarDay[]> {
    return this.batch.pricing;
  }

  async writePrices(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('prices');
  }

  async writeAvailability(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('availability');
  }
}

/** Explicit safe path: reuse already-imported normalized rows (no full snapshot in metadata). */
export class ImportedRowsChannelLiveCoreAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider: ChannelManagerProvider;
  readonly capabilities = MANUAL_LIVE_CAPABILITIES;
  private readonly connectionId: string;

  constructor(connectionId: string, provider: ChannelManagerProvider) {
    this.connectionId = connectionId;
    this.provider = provider;
  }

  getIdentity(): ChannelLiveAdapterIdentity {
    return { provider: this.provider, label: 'Уже импортированные строки', supportsRealApi: false };
  }

  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
    return normalizeExternalBookingStatus(raw);
  }

  classifyBookingChange(previousStatus: string | null | undefined, next: NormalizedExternalBookingStatus): ChannelLiveBookingChangeKind {
    return classifyBookingChange(previousStatus, next);
  }

  getProviderCursorPlaceholder(): ChannelLiveProviderCursor[] {
    return cursorPlaceholder();
  }

  async listExternalProperties(): Promise<ChannelLiveExternalProperty[]> {
    const rows = await listImportedChannelObjects(this.connectionId);
    return rows.map((item) => ({
      externalObjectId: text(item.external_object_id),
      externalListingId: nullableText(item.external_listing_id),
      title: nullableText(item.title),
      city: nullableText(item.city),
      safeAddressSummary: nullableText(item.safe_address_summary),
      capacity: numberOrNull(item.capacity),
      status: text(item.status) || 'unknown',
      propertySetupId: nullableText(item.matched_property_setup_id),
    })).filter((item) => item.externalObjectId);
  }

  async fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    const rows = await listImportedChannelBookings(this.connectionId);
    return rows.map((item) => {
      const status = this.normalizeBookingStatus(item.status);
      return {
        externalBookingId: text(item.external_booking_id),
        externalObjectId: nullableText(item.external_object_id),
        guestSafeName: nullableText(item.guest_safe_name),
        guestContactRef: nullableText(item.guest_contact_ref),
        checkInDate: normalizeDate(item.checkin_date),
        checkOutDate: normalizeDate(item.checkout_date),
        guestCount: numberOrNull(item.guest_count),
        status,
        changeKind: this.classifyBookingChange(null, status),
      };
    }).filter((item) => item.externalBookingId);
  }

  async fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    const rows = await listChannelCalendarSnapshots(this.connectionId);
    return rows.map((item) => ({
      externalObjectId: text(item.external_object_id),
      date: normalizeDate(item.date) ?? '',
      availabilityStatus: text(item.availability_status) || 'unknown',
      minStay: numberOrNull(item.min_stay),
      priceAmount: numberOrNull(item.price_amount),
      currency: nullableText(item.currency),
    })).filter((item) => item.externalObjectId && item.date);
  }

  async fetchPricingSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchCalendarSnapshot();
  }

  async loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    const [properties, bookings, calendar] = await Promise.all([
      this.listExternalProperties(),
      this.fetchInitialBookingSnapshot(),
      this.fetchCalendarSnapshot(),
    ]);
    if (!properties.length && !bookings.length && !calendar.length) {
      throw new Error('Нет ранее импортированных строк. Передайте JSON-снимок или сначала выполните manual snapshot import.');
    }
    return { properties, bookings, calendar, pricing: [], cursors: this.getProviderCursorPlaceholder() };
  }

  async readBookings(): Promise<ChannelLiveExternalBooking[]> {
    return this.fetchInitialBookingSnapshot();
  }

  async readCalendar(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchCalendarSnapshot();
  }

  async readRates(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchPricingSnapshot();
  }

  async writePrices(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('prices');
  }

  async writeAvailability(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('availability');
  }
}

export function createChannelLiveCoreAdapter(
  provider: ChannelManagerProvider,
  options?: {
    snapshot?: ManualChannelSnapshot;
    incrementalDelta?: ManualChannelIncrementalDelta;
    reuseImportedRows?: boolean;
    connectionId?: string;
  },
): ChannelManagerLiveCoreAdapter {
  if (options?.incrementalDelta) return new ManualChannelLiveIncrementalAdapter(options.incrementalDelta);
  if (options?.snapshot) return new ManualChannelLiveCoreAdapter(options.snapshot);
  if (options?.reuseImportedRows) {
    if (!options.connectionId) throw new Error('Для повторного использования импортированных строк нужен ID подключения.');
    return new ImportedRowsChannelLiveCoreAdapter(options.connectionId, provider);
  }
  if (provider === 'manual') throw new Error('Для ручного Live Core нужен JSON-снимок или явное reuseImportedRows.');
  throw new Error(`Реальный API ${provider} в этой версии не подключён. Используйте ручной снимок JSON как reference adapter.`);
}

// ---------------------------------------------------------------------------
// Sync counters / status / atomic execution guard
// ---------------------------------------------------------------------------

export type ChannelLiveSyncCounters = {
  imported: number;
  updated: number;
  cancelled: number;
  skipped: number;
  failed: number;
  objects: number;
  calendarDays: number;
  prices: number;
  /** Incremental-friendly aliases (imported == created for create path). */
  created: number;
  restored: number;
};

export type ChannelLiveSyncResult = {
  run: ChannelImportRun;
  connection: ChannelManagerConnection;
  stage: ChannelLiveSyncStage;
  status: 'completed' | 'completed_with_warnings' | 'failed';
  counters: ChannelLiveSyncCounters;
  warnings: ChannelImportConflict[];
  safeError: ChannelLiveSafeError | null;
  cursors: ChannelLiveProviderCursor[];
  retryable: boolean;
  cursorCommitted?: boolean;
  committedCursor?: ChannelLiveCommittedCursor | null;
  replayed?: boolean;
};

export type SafeIncrementalRunSummary = {
  id: string;
  status: string;
  importType: string;
  stage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  counters: ChannelLiveSyncCounters | null;
  safeError: ChannelLiveSafeError | null;
};

export type ChannelLiveCoreStatus = {
  provider: ChannelManagerProvider;
  connectionId: string;
  connectionState: string;
  lastSuccessfulSyncAt: string | null;
  lastSuccessfulInitialSyncAt: string | null;
  lastSuccessfulIncrementalSyncAt: string | null;
  latestRun: {
    id: string;
    status: string;
    importType: string;
    startedAt: string | null;
    finishedAt: string | null;
    stage: string | null;
    counters: ChannelLiveSyncCounters | null;
    safeError: ChannelLiveSafeError | null;
  } | null;
  latestIncrementalRun: {
    id: string;
    status: string;
    importType: string;
    startedAt: string | null;
    finishedAt: string | null;
    stage: string | null;
    counters: ChannelLiveSyncCounters | null;
    safeError: ChannelLiveSafeError | null;
  } | null;
  counters: ChannelLiveSyncCounters | null;
  warning: string | null;
  blocker: string | null;
  retryable: boolean;
  liveCoreEnabled: boolean;
  initialSyncEnabled: boolean;
  incrementalSyncEnabled: boolean;
  reconciliationReady: boolean;
  realProviderApiEnabled: boolean;
  schemaReady: boolean;
  schemaVersion: number;
  cursorPresent: boolean;
  cursorUpdatedAt: string | null;
  cursorSourceRunId: string | null;
  cursorCheckpointHash: string | null;
  cursorPlaceholder: ChannelLiveProviderCursor[];
};

function emptyCounters(): ChannelLiveSyncCounters {
  return {
    imported: 0, updated: 0, cancelled: 0, skipped: 0, failed: 0,
    objects: 0, calendarDays: 0, prices: 0, created: 0, restored: 0,
  };
}

function readCounters(metadata: Record<string, unknown> | undefined): ChannelLiveSyncCounters | null {
  const raw = metadata?.liveCoreCounters;
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const imported = Number(row.imported ?? row.created ?? 0);
  const skipped = Number(row.skipped ?? 0);
  return {
    imported,
    updated: Number(row.updated ?? 0),
    cancelled: Number(row.cancelled ?? 0),
    skipped,
    failed: Number(row.failed ?? 0),
    objects: Number(row.objects ?? 0),
    calendarDays: Number(row.calendarDays ?? 0),
    prices: Number(row.prices ?? 0),
    created: Number(row.created ?? imported),
    restored: Number(row.restored ?? 0),
  };
}

function assertUuid(value: unknown, label = 'ID'): string {
  const id = text(value);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) {
    throw new Error(`${label} указан неверно.`);
  }
  return id;
}

async function getConnection(connectionId: string): Promise<ChannelManagerConnection> {
  const connection = await getChannelManagerConnectionStatus({ connectionId: assertUuid(connectionId, 'ID подключения') });
  if (!connection) throw new Error('Подключение не найдено.');
  return connection;
}

function mapRun(row: Record<string, unknown>): ChannelImportRun {
  return {
    id: text(row.id),
    connectionId: text(row.connection_id),
    provider: text(row.provider) as ChannelManagerProvider,
    status: text(row.status),
    importType: text(row.import_type) as ChannelImportRun['importType'],
    startedAt: nullableText(row.started_at),
    finishedAt: nullableText(row.finished_at),
    importedObjectsCount: Number(row.imported_objects_count ?? 0),
    importedBookingsCount: Number(row.imported_bookings_count ?? 0),
    importedCalendarDaysCount: Number(row.imported_calendar_days_count ?? 0),
    importedPricesCount: Number(row.imported_prices_count ?? 0),
    warnings: Array.isArray(row.warnings) ? row.warnings : [],
    errors: Array.isArray(row.errors) ? row.errors : [],
    safeSummary: nullableText(row.safe_summary),
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
  };
}

function stripFullSnapshot(metadata: Record<string, unknown>): Record<string, unknown> {
  const { lastManualSnapshot: _omit, ...rest } = metadata;
  return rest;
}

function snapshotReceipt(snapshot: ManualChannelSnapshot, runId: string): Record<string, unknown> {
  const normalized = validateManualChannelSnapshot(snapshot);
  return {
    snapshotHash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
    sourceImportRunId: runId,
    rowCounts: {
      objects: normalized.objects.length,
      bookings: normalized.bookings.length,
      calendar: normalized.calendar.length,
      pricing: normalized.pricing.length,
    },
    receivedAt: new Date().toISOString(),
  };
}

/**
 * Read-only schema readiness probe via service-role RPC.
 * Must never insert/delete booking_channel_import_runs rows.
 */
export async function probeChannelLiveCoreSchema(_connectionId?: string): Promise<ChannelLiveCoreSchemaState> {
  if (schemaStateOverride) return schemaStateOverride;

  const now = Date.now();
  if (schemaStateCache) {
    const ttl = schemaStateCache.state.ready ? SCHEMA_STATE_TTL_MS : SCHEMA_STATE_FAILURE_TTL_MS;
    if (now - schemaStateCache.at < ttl) return schemaStateCache.state;
  }

  const { data, error } = await supabase.rpc('channel_manager_live_core_schema_state');
  if (error || data == null) {
    const failed: ChannelLiveCoreSchemaState = {
      schemaVersion: 0,
      initialSyncTypeReady: false,
      incrementalSyncTypeReady: false,
      atomicRunningGuardReady: false,
      atomicLiveSyncGuardReady: false,
      cursorStorageReady: false,
      atomicCommitRpcReady: false,
      replayFinalizeRpcReady: false,
      scopedConnectionWritesReady: false,
      ready: false,
      ...emptyReconciliationFlags(),
      blocker: LIVE_CORE_MIGRATION_BLOCKER,
    };
    schemaStateCache = { at: now, state: failed };
    return failed;
  }

  const state = schemaStateFromRpcPayload(data);
  const { data: scopeGuardData, error: scopeGuardError } = await supabase.rpc(
    'channel_manager_live_scope_guard_state_v1',
  );
  state.scopedConnectionWritesReady = (
    !scopeGuardError
    && scopeGuardData != null
    && typeof scopeGuardData === 'object'
    && (scopeGuardData as Record<string, unknown>).scopedConnectionWritesReady === true
  );

  if (state.schemaVersion >= 2) {
    const complete = state.initialSyncTypeReady
      && state.incrementalSyncTypeReady
      && state.atomicLiveSyncGuardReady
      && state.cursorStorageReady
      && state.atomicCommitRpcReady
      && state.replayFinalizeRpcReady
      && state.scopedConnectionWritesReady;
    state.ready = complete;
    if (!state.scopedConnectionWritesReady) {
      state.blocker = LIVE_CORE_SCOPE_GUARD_MIGRATION_BLOCKER;
    } else if (!complete && !state.blocker) {
      state.blocker = LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER;
    }
    if (complete) state.blocker = null;
    state.reconciliationReady = complete
      && state.reconciliationTypeReady
      && state.reconciliationTablesReady
      && state.reconciliationGuardReady
      && state.reconciliationFinalizeRpcReady;
  } else if (
    !state.initialSyncTypeReady
    || !state.atomicRunningGuardReady
    || !state.scopedConnectionWritesReady
  ) {
    state.ready = false;
    if (!state.scopedConnectionWritesReady) {
      state.blocker = LIVE_CORE_SCOPE_GUARD_MIGRATION_BLOCKER;
    } else if (!state.blocker) {
      state.blocker = LIVE_CORE_MIGRATION_BLOCKER;
    }
  } else {
    state.ready = true;
    state.blocker = null;
  }
  schemaStateCache = { at: now, state };
  return state;
}

/** Mark stale running live sync rows failed, preserving evidence. */
export async function recoverStaleInitialSyncRuns(
  connectionId: string,
  nowMs: number = Date.now(),
): Promise<string[]> {
  return recoverStaleLiveSyncRuns(connectionId, nowMs);
}

export async function recoverStaleLiveSyncRuns(
  connectionId: string,
  nowMs: number = Date.now(),
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<string[]> {
  const connection = await getConnection(connectionId);
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  if (scope.connectionId !== connection.id) {
    throw Object.assign(new Error('Контур подключения не совпадает с подключением.'), {
      code: 'account_scope_mismatch',
    });
  }
  await assertChannelManagerConnectionScopeCurrent(scope);
  const { data: running, error } = await supabase
    .from('booking_channel_import_runs')
    .select('*')
    .eq('connection_id', connection.id)
    .in('import_type', ['initial_sync', 'incremental_sync', 'reconciliation_recovery'])
    .eq('status', 'running');
  if (error) throw new Error(error.message);

  const recovered: string[] = [];
  for (const row of (running ?? []) as Record<string, unknown>[]) {
    const startedAt = Date.parse(text(row.started_at || row.created_at));
    // Fresh runs (under threshold) must never be recovered.
    if (!Number.isFinite(startedAt) || nowMs - startedAt < STALE_LIVE_SYNC_TIMEOUT_MS) continue;
    const finishedAt = new Date(nowMs).toISOString();
    const importType = text(row.import_type) || 'initial_sync';
    const runId = text(row.id);
    const metadata = {
      ...((row.metadata as Record<string, unknown>) ?? {}),
      liveCore: true,
      liveCoreStage: 'failed',
      staleRecovered: true,
      staleRecoveredAt: finishedAt,
      failedStage: text((row.metadata as Record<string, unknown>)?.liveCoreStage) || 'acquire_guard',
      safeError: {
        stage: text((row.metadata as Record<string, unknown>)?.liveCoreStage) || 'acquire_guard',
        code: 'stale_running_run',
        message: `Зависший ${importType} помечен как failed по timeout; evidence сохранены.`,
        retryable: true,
      },
    };
    const { error: updateError } = await supabase.from('booking_channel_import_runs').update({
      status: 'failed',
      finished_at: finishedAt,
      errors: [metadata.safeError],
      safe_summary: `${importType} прерван по stale timeout. Ранее сохранённые данные не удалены.`,
      metadata,
      updated_at: finishedAt,
    }).eq('id', runId).eq('connection_id', connection.id).eq('status', 'running');
    if (updateError) throw new Error(updateError.message);

    // Release lease only when lease.runId equals the stale run being recovered.
    const lease = connection.metadata?.liveSyncLease as Record<string, unknown> | undefined;
    if (lease && text(lease.runId) === runId) {
      try {
        await writeLiveSyncLease(connection.id, {
          runId,
          status: 'released',
          releasedAt: finishedAt,
          importType,
          staleRecovered: true,
        }, { updatedAt: finishedAt, expectedScope: scope });
      } catch {
        // Best-effort lease release; running-row mark failed is authoritative.
      }
    }

    recovered.push(runId);
  }
  return recovered;
}

/**
 * Atomic per-connection live-sync guard: insert running initial_sync,
 * incremental_sync, or reconciliation_recovery.
 * Unique partial index enforces exclusivity across all three types; 23505 => execution_guard.
 */
export async function acquireChannelLiveSyncGuard(
  connectionId: string,
  options?: { importType?: ChannelLiveSyncImportType; expectedScope?: ChannelManagerCanonicalScope },
): Promise<
  { ok: true; run: ChannelImportRun } | { ok: false; reason: string; code: 'execution_guard' | 'migration_missing' }
> {
  const importType = options?.importType ?? 'initial_sync';
  const connection = await getConnection(connectionId);
  const scope = options?.expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  if (scope.connectionId !== connection.id) {
    throw Object.assign(new Error('Контур подключения не совпадает с подключением.'), {
      code: 'account_scope_mismatch',
    });
  }
  await assertChannelManagerConnectionScopeCurrent(scope);
  const schema = await probeChannelLiveCoreSchema(connection.id);
  if (!schema.scopedConnectionWritesReady) {
    return {
      ok: false,
      reason: schema.blocker ?? LIVE_CORE_SCOPE_GUARD_MIGRATION_BLOCKER,
      code: 'migration_missing',
    };
  }
  if (importType === 'reconciliation_recovery') {
    if (!schema.reconciliationReady) {
      return {
        ok: false,
        reason: schema.blocker
          && !schema.ready
          ? schema.blocker
          : LIVE_CORE_RECONCILIATION_MIGRATION_BLOCKER,
        code: 'migration_missing',
      };
    }
  } else if (importType === 'incremental_sync') {
    if (
      schema.schemaVersion < 2
      || !schema.incrementalSyncTypeReady
      || !schema.atomicLiveSyncGuardReady
      || !schema.cursorStorageReady
      || !schema.atomicCommitRpcReady
      || !schema.replayFinalizeRpcReady
      || !schema.scopedConnectionWritesReady
    ) {
      return { ok: false, reason: schema.blocker ?? LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER, code: 'migration_missing' };
    }
  } else if (
    !schema.ready
    && !(
      schema.initialSyncTypeReady
      && schema.atomicRunningGuardReady
      && schema.scopedConnectionWritesReady
    )
  ) {
    return { ok: false, reason: schema.blocker ?? 'Миграция Live Core не применена.', code: 'migration_missing' };
  }

  await recoverStaleLiveSyncRuns(connection.id, Date.now(), scope);

  const runId = randomUUID();
  const now = new Date().toISOString();
  const { data: acquireData, error } = await supabase.rpc('channel_manager_acquire_live_sync_guard_scoped_v1', {
    p_connection_id: connection.id,
    p_expected_scope: connectionScopeToRpc(scope),
    p_run_id: runId,
    p_provider: connection.provider,
    p_import_type: importType,
    p_started_at: now,
    p_metadata: {
      liveCore: true,
      liveCoreStage: 'acquire_guard',
      liveCoreCounters: emptyCounters(),
      cursorPlaceholder: [],
      canonicalConnectionScope: {
        ownerSetupId: scope.ownerSetupId,
        propertySetupId: scope.propertySetupId,
        propertyId: scope.propertyId,
        accountId: scope.accountId,
      },
      ...(importType === 'reconciliation_recovery' ? { reconciliationRecovery: true } : {}),
    },
  });

  if (error) {
    if (isInitialSyncTypeRejected(error)) {
      return {
        ok: false,
        reason: importType === 'reconciliation_recovery'
          ? LIVE_CORE_RECONCILIATION_MIGRATION_BLOCKER
          : importType === 'incremental_sync'
            ? LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER
            : 'Миграция Channel Manager Live Core ещё не применена. Initial sync недоступен.',
        code: 'migration_missing',
      };
    }
    throw new Error(error.message);
  }

  const acquirePayload = acquireData && typeof acquireData === 'object'
    ? acquireData as { success?: boolean; code?: string; message?: string; run?: unknown }
    : null;
  if (!acquirePayload || acquirePayload.success !== true || !acquirePayload.run || typeof acquirePayload.run !== 'object') {
    if (acquirePayload?.code === 'execution_guard') {
      return { ok: false, reason: 'Синхронизация уже выполняется для этого подключения.', code: 'execution_guard' };
    }
    throw scopedRpcError(acquirePayload, 'Не удалось атомарно создать Live Core run в canonical scope.');
  }
  const data = acquirePayload.run as Record<string, unknown>;

  // Diagnostic lease only — not the primary lock. Narrow write preserves concurrent cursor commits.
  // Lease write failure must not leave an unexplained orphan: the unique running row remains the
  // authoritative guard, and we record leaseWriteFailed on that same run when possible.
  let leaseWriteFailed = false;
  try {
    await writeLiveSyncLease(connection.id, {
      runId,
      status: 'held',
      acquiredAt: now,
      importType,
    }, { lastImportAt: now, updatedAt: now, expectedScope: scope });
  } catch (leaseError) {
    const failedAt = new Date().toISOString();
    const leaseErrorCode = (leaseError as { code?: string })?.code;
    if (leaseErrorCode === 'account_scope_mismatch' || leaseErrorCode === 'connection_scope_invalid') {
      const safeError = {
        stage: 'acquire_guard',
        code: leaseErrorCode,
        message: redactLiveCoreErrorMessage(
          leaseError instanceof Error ? leaseError.message : leaseError,
        ),
        retryable: true,
      };
      await supabase.from('booking_channel_import_runs').update({
        status: 'failed',
        finished_at: failedAt,
        errors: [safeError],
        safe_summary: 'Live sync остановлен: canonical connection scope изменился.',
        metadata: {
          ...(((data as Record<string, unknown>).metadata as Record<string, unknown>) ?? {}),
          liveCore: true,
          liveCoreStage: 'failed',
          failedStage: 'acquire_guard',
          safeError,
        },
        updated_at: failedAt,
      }).eq('id', runId).eq('connection_id', connection.id).eq('status', 'running');
      throw leaseError;
    }

    leaseWriteFailed = true;
    try {
      const runRow = data as Record<string, unknown>;
      const metadata = {
        ...((runRow.metadata as Record<string, unknown>) ?? {}),
        liveCore: true,
        liveCoreStage: 'acquire_guard',
        leaseWriteFailed: true,
      };
      await supabase.from('booking_channel_import_runs').update({
        warnings: [
          ...(Array.isArray(runRow.warnings) ? runRow.warnings : []),
          {
            type: 'lease_write_failed',
            severity: 'warning',
            message: 'Diagnostic liveSyncLease не записан; уникальный running-run остаётся первичным lock.',
          },
        ],
        metadata,
        updated_at: failedAt,
      }).eq('id', runId).eq('connection_id', connection.id).eq('status', 'running');
    } catch {
      // Best-effort annotation only; running row is still the intentional primary lock.
    }
  }

  const run = mapRun(data as Record<string, unknown>);
  if (leaseWriteFailed) {
    return {
      ok: true,
      run: {
        ...run,
        warnings: [
          ...run.warnings,
          {
            type: 'lease_write_failed',
            severity: 'warning',
            message: 'Diagnostic liveSyncLease не записан; уникальный running-run остаётся первичным lock.',
          },
        ],
        metadata: { ...run.metadata, leaseWriteFailed: true },
      },
    };
  }
  return { ok: true, run };
}

function connectionScopeMismatchError(message = 'Контур подключения изменился во время операции.'): Error {
  return Object.assign(new Error(message), {
    code: 'account_scope_mismatch',
  });
}

function connectionScopeToRpc(scope: ChannelManagerCanonicalScope): Record<string, unknown> {
  return {
    ownerSetupId: scope.ownerSetupId,
    propertySetupId: scope.propertySetupId,
    propertyId: scope.propertyId,
    accountId: scope.accountId,
  };
}

function scopedRpcError(
  payload: { code?: string; message?: string } | null,
  fallback: string,
): Error {
  const code = text(payload?.code) || 'scoped_connection_write_failed';
  const message = text(payload?.message) || fallback;
  return Object.assign(new Error(message), { code });
}

async function updateConnectionWithinCanonicalScope(
  expectedScope: ChannelManagerCanonicalScope,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc('channel_manager_update_live_connection_scoped_v1', {
    p_connection_id: expectedScope.connectionId,
    p_expected_scope: connectionScopeToRpc(expectedScope),
    p_patch: patch,
  });
  const payload = data && typeof data === 'object'
    ? data as { success?: boolean; code?: string; message?: string; connection?: unknown }
    : null;
  if (error) throw new Error(error.message);
  if (!payload || payload.success !== true) {
    throw scopedRpcError(payload, 'Не удалось атомарно обновить подключение в canonical scope.');
  }
  if (!payload.connection || typeof payload.connection !== 'object') {
    throw Object.assign(new Error('Scoped connection update не вернул строку подключения.'), {
      code: 'scoped_connection_write_failed',
    });
  }
  return payload.connection as Record<string, unknown>;
}

async function writeLiveSyncLease(
  connectionId: string,
  lease: Record<string, unknown>,
  options?: { lastImportAt?: string; updatedAt?: string; expectedScope?: ChannelManagerCanonicalScope },
): Promise<void> {
  const updatedAt = options?.updatedAt ?? new Date().toISOString();
  const expectedScope = options?.expectedScope;
  if (!expectedScope || expectedScope.connectionId !== connectionId) {
    throw Object.assign(new Error('Для liveSyncLease нужен canonical connection scope.'), {
      code: 'connection_scope_invalid',
    });
  }

  const { data, error } = await supabase.rpc('channel_manager_set_live_sync_lease_scoped_v1', {
    p_connection_id: connectionId,
    p_expected_scope: connectionScopeToRpc(expectedScope),
    p_lease: lease,
    p_updated_at: updatedAt,
    p_last_import_at: options?.lastImportAt ?? null,
  });
  const payload = data && typeof data === 'object'
    ? data as { success?: boolean; code?: string; message?: string }
    : null;
  if (!error && payload?.success === true) return;
  if (payload?.code === 'account_scope_mismatch' || payload?.code === 'connection_scope_invalid') {
    throw scopedRpcError(payload, 'Контур подключения изменился во время lease write.');
  }

  // Scoped fallback keeps metadata merge safe even if the dedicated lease wrapper fails.
  const fresh = await getConnection(connectionId);
  const patch: Record<string, unknown> = {
    metadata: {
      ...stripFullSnapshot(fresh.metadata),
      liveSyncLease: lease,
    },
    updated_at: updatedAt,
  };
  if (options?.lastImportAt) patch.last_import_at = options.lastImportAt;
  await updateConnectionWithinCanonicalScope(expectedScope, patch);
}

export async function releaseChannelLiveSyncLease(connectionId: string, runId: string): Promise<void> {
  const connection = await getConnection(connectionId);
  const scope = await resolveChannelManagerConnectionScope(connection);
  await assertChannelManagerConnectionScopeCurrent(scope);
  const lease = connection.metadata?.liveSyncLease as Record<string, unknown> | undefined;
  if (lease && text(lease.runId) !== runId) return;
  const now = new Date().toISOString();
  await writeLiveSyncLease(
    connectionId,
    { runId, status: 'released', releasedAt: now },
    { updatedAt: now, expectedScope: scope },
  );
}

async function updateRunProgress(
  runId: string,
  patch: {
    stage: ChannelLiveSyncStage;
    counters?: ChannelLiveSyncCounters;
    warnings?: unknown[];
    errors?: unknown[];
    status?: string;
    finishedAt?: string | null;
    safeSummary?: string | null;
    metadata?: Record<string, unknown>;
    objects?: number;
    bookings?: number;
    calendarDays?: number;
    prices?: number;
  },
): Promise<ChannelImportRun> {
  const { data: current, error: loadError } = await supabase.from('booking_channel_import_runs').select('*').eq('id', runId).maybeSingle();
  if (loadError || !current) throw new Error(loadError?.message ?? 'Запуск синхронизации не найден.');

  const runMetadata = (current.metadata as Record<string, unknown>) ?? {};
  const storedScope = runMetadata.canonicalConnectionScope;
  if (!storedScope || typeof storedScope !== 'object') {
    throw Object.assign(new Error('У Live Core run отсутствует canonical connection scope.'), {
      code: 'connection_scope_invalid',
    });
  }
  const scopeRow = storedScope as Record<string, unknown>;
  const expectedScope: ChannelManagerCanonicalScope = {
    connectionId: text(current.connection_id),
    ownerSetupId: text(scopeRow.ownerSetupId),
    propertySetupId: text(scopeRow.propertySetupId),
    propertyId: nullableText(scopeRow.propertyId),
    accountId: nullableText(scopeRow.accountId),
  };
  if (!expectedScope.connectionId || !expectedScope.ownerSetupId || !expectedScope.propertySetupId) {
    throw Object.assign(new Error('Canonical connection scope run повреждён.'), {
      code: 'connection_scope_invalid',
    });
  }

  const metadata = {
    ...runMetadata,
    ...(patch.metadata ?? {}),
    liveCore: true,
    liveCoreStage: patch.stage,
    liveCoreCounters: patch.counters ?? readCounters(runMetadata) ?? emptyCounters(),
  };
  if (findSecretPath(metadata)) throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');

  const now = new Date().toISOString();
  const runPatch = {
    status: patch.status ?? current.status,
    finished_at: patch.finishedAt === undefined ? current.finished_at : patch.finishedAt,
    imported_objects_count: patch.objects ?? current.imported_objects_count,
    imported_bookings_count: patch.bookings ?? current.imported_bookings_count,
    imported_calendar_days_count: patch.calendarDays ?? current.imported_calendar_days_count,
    imported_prices_count: patch.prices ?? current.imported_prices_count,
    warnings: patch.warnings ?? current.warnings,
    errors: patch.errors ?? current.errors,
    safe_summary: patch.safeSummary === undefined ? current.safe_summary : patch.safeSummary,
    metadata,
    updated_at: now,
  };
  const { data, error } = await supabase.rpc('channel_manager_update_import_run_scoped_v1', {
    p_connection_id: expectedScope.connectionId,
    p_expected_scope: connectionScopeToRpc(expectedScope),
    p_run_id: runId,
    p_patch: runPatch,
  });
  const payload = data && typeof data === 'object'
    ? data as { success?: boolean; code?: string; message?: string; run?: unknown }
    : null;
  if (error) throw new Error(error.message);
  if (!payload || payload.success !== true || !payload.run || typeof payload.run !== 'object') {
    throw scopedRpcError(payload, 'Не удалось атомарно обновить Live Core run в canonical scope.');
  }
  return mapRun(payload.run as Record<string, unknown>);
}

async function markRunFailedEvidence(
  runId: string,
  connectionId: string,
  input: {
    stage: ChannelLiveSyncStage;
    counters: ChannelLiveSyncCounters;
    warnings: unknown[];
    errors: unknown[];
    finishedAt: string;
    safeSummary: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const { data: current, error: loadError } = await supabase
    .from('booking_channel_import_runs')
    .select('*')
    .eq('id', runId)
    .eq('connection_id', connectionId)
    .maybeSingle();
  if (loadError) throw new Error(loadError.message);
  if (!current || current.status !== 'running') return;

  const metadata = {
    ...((current.metadata as Record<string, unknown>) ?? {}),
    ...(input.metadata ?? {}),
    liveCore: true,
    liveCoreStage: 'failed',
    liveCoreCounters: input.counters,
    failedStage: input.stage,
  };
  if (findSecretPath(metadata)) {
    throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');
  }

  const { error } = await supabase.from('booking_channel_import_runs').update({
    status: 'failed',
    finished_at: input.finishedAt,
    warnings: input.warnings,
    errors: input.errors,
    safe_summary: input.safeSummary,
    metadata,
    updated_at: input.finishedAt,
  }).eq('id', runId).eq('connection_id', connectionId).eq('status', 'running');
  if (error) throw new Error(error.message);
}

async function applyExternalCancellation(
  matchedBookingId: string,
  scope?: { propertyId: string; accountId: string } | null,
): Promise<'cancelled' | 'skipped'> {
  let query = supabase
    .from('booking_ops_records')
    .select('id,account_id,property_id,normalized_status,ops_status')
    .eq('id', matchedBookingId);
  if (scope?.propertyId && scope?.accountId) {
    query = query.eq('property_id', scope.propertyId).eq('account_id', scope.accountId);
  }
  const { data: booking, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!booking) {
    if (scope?.propertyId && scope?.accountId) {
      throw Object.assign(
        new Error('Сопоставление брони вне контура подключения. Отмена заблокирована.'),
        { code: 'account_scope_mismatch' },
      );
    }
    return 'skipped';
  }
  const status = text(booking.normalized_status || booking.ops_status).toLowerCase();
  if (status === 'cancelled' || status === 'canceled') return 'skipped';
  const accountId = scope?.accountId || nullableText(booking.account_id);
  if (!accountId) {
    throw Object.assign(
      new Error('Нельзя отменить бронь: не указан account_id. Нужна проверка оператором.'),
      { code: 'missing_account_id' },
    );
  }
  const result = await cancelReservation({
    accountId,
    reservationId: matchedBookingId,
    actorId: 'channel-manager-live-core',
    reason: 'channel_manager_live_core_external_cancel',
  });
  return result.changed ? 'cancelled' : 'skipped';
}

type UpdateOutcome = 'updated' | 'skipped' | 'failed';
type RestoreOutcome = 'restored' | 'skipped' | 'failed';

async function applyExternalRestoration(
  imported: Record<string, unknown>,
  warnings: ChannelImportConflict[],
  scope?: { propertyId: string; accountId: string } | null,
): Promise<RestoreOutcome> {
  const matchedBookingId = text(imported.matched_booking_id);
  if (!matchedBookingId) return 'skipped';
  let query = supabase
    .from('booking_ops_records')
    .select('id,account_id,property_id,unit_id,guest_name,check_in_at,check_out_at,normalized_status')
    .eq('id', matchedBookingId);
  if (scope?.propertyId && scope?.accountId) {
    query = query.eq('property_id', scope.propertyId).eq('account_id', scope.accountId);
  }
  const { data: current, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!current) {
    if (scope?.propertyId && scope?.accountId) {
      warnings.push({
        type: 'account_scope_mismatch',
        severity: 'blocker',
        entityId: text(imported.id),
        message: 'Сопоставление брони вне контура подключения. Восстановление заблокировано.',
      });
      return 'failed';
    }
    return 'skipped';
  }
  const status = text(current.normalized_status).toLowerCase();
  if (status !== 'cancelled' && status !== 'canceled') return 'skipped';

  const checkIn = nullableText(imported.checkin_date) || (current.check_in_at ? String(current.check_in_at).slice(0, 10) : null);
  const checkOut = nullableText(imported.checkout_date) || (current.check_out_at ? String(current.check_out_at).slice(0, 10) : null);
  const accountId = scope?.accountId || nullableText(current.account_id);
  const propertyId = scope?.propertyId || nullableText(current.property_id);
  if (!accountId || !propertyId || !checkIn || !checkOut) {
    warnings.push({
      type: 'restore_blocked',
      severity: 'blocker',
      entityId: text(imported.id),
      message: 'Нельзя восстановить бронь: недостаточно account_id/property_id/дат. Нужна проверка оператором.',
    });
    return 'failed';
  }

  const result = await restoreReservation({
    accountId,
    reservationId: matchedBookingId,
    actorId: 'channel-manager-live-core',
    propertyId,
    unitId: nullableText(current.unit_id),
    checkIn,
    checkOut,
    reason: 'channel_manager_live_core_external_restore',
  });
  if (result.blocked) {
    warnings.push({
      type: 'availability_conflict',
      severity: 'blocker',
      entityId: text(imported.id),
      message: 'Восстановление заблокировано: подтверждённый конфликт доступности (overbooking).',
    });
    return 'failed';
  }
  return result.changed ? 'restored' : 'skipped';
}

async function applyExternalBookingUpdate(
  imported: Record<string, unknown>,
  warnings: ChannelImportConflict[],
  scope?: { propertyId: string; accountId: string } | null,
  halves?: { booking: boolean; contact: boolean },
): Promise<UpdateOutcome> {
  const matchedBookingId = text(imported.matched_booking_id);
  if (!matchedBookingId) return 'skipped';
  const checkIn = nullableText(imported.checkin_date);
  const checkOut = nullableText(imported.checkout_date);
  const guestName = nullableText(imported.guest_safe_name);
  const guestCount = numberOrNull(imported.guest_count);
  let query = supabase
    .from('booking_ops_records')
    .select('id,account_id,property_id,unit_id,guest_name,guest_count,check_in_at,check_out_at,normalized_status')
    .eq('id', matchedBookingId);
  if (scope?.propertyId && scope?.accountId) {
    query = query.eq('property_id', scope.propertyId).eq('account_id', scope.accountId);
  }
  const { data: current, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!current) {
    if (scope?.propertyId && scope?.accountId) {
      warnings.push({
        type: 'account_scope_mismatch',
        severity: 'blocker',
        entityId: text(imported.id),
        message: 'Сопоставление брони вне контура подключения. Обновление заблокировано.',
      });
      return 'failed';
    }
    return 'skipped';
  }
  if (text(current.normalized_status).toLowerCase() === 'cancelled' && !halves?.contact) return 'skipped';
  if(halves?.booking&&['checked_in','checked_out'].includes(text(current.normalized_status).toLowerCase()))throw Error('physical_lifecycle_operator_review_required');

  const currentCheckIn = current.check_in_at ? String(current.check_in_at).slice(0, 10) : null;
  const currentCheckOut = current.check_out_at ? String(current.check_out_at).slice(0, 10) : null;
  const datesChanged = halves?.booking!==false && Boolean((checkIn && checkIn !== currentCheckIn) || (checkOut && checkOut !== currentCheckOut));
  const guestChanged = halves?.contact!==false && Boolean(guestName && guestName !== text(current.guest_name));
  const guestCountChanged = halves?.booking!==false && guestCount != null && guestCount !== numberOrNull(current.guest_count);
  if (!datesChanged && !guestChanged && !guestCountChanged) return 'skipped';

  const accountId = scope?.accountId || nullableText(current.account_id);
  const propertyId = scope?.propertyId || nullableText(current.property_id);
  if (!accountId || !propertyId) {
    warnings.push({
      type: 'account_scope_mismatch',
      severity: 'blocker',
      entityId: text(imported.id),
      message: 'Нельзя обновить бронь: canonical account/property контур недоступен.',
    });
    return 'failed';
  }
  const expectedScope = { accountId, propertyId };

  if (datesChanged) {
    if (!checkIn || !checkOut) {
      warnings.push({
        type: 'availability_update_blocked',
        severity: 'blocker',
        entityId: text(imported.id),
        message: 'Нельзя изменить даты: недостаточно дат. Нужна проверка оператором.',
      });
      return 'failed';
    }
    const availability = await getUnifiedAvailability({
      accountId,
      propertyId,
      unitId: nullableText(current.unit_id),
      checkIn,
      checkOut,
      excludeReservationId: matchedBookingId,
    });
    if (!availability.available) {
      warnings.push({
        type: 'availability_conflict',
        severity: 'blocker',
        entityId: text(imported.id),
        message: 'Подтверждённый конфликт доступности — даты не изменены.',
      });
      return 'failed';
    }
    const result = await updateBookingOpsRecord(matchedBookingId, {
      guestName: guestChanged ? guestName ?? undefined : undefined,
      guestCount: guestCountChanged ? guestCount ?? undefined : undefined,
      checkInAt: checkIn,
      checkOutAt: checkOut,
    }, { actorType: 'admin', expectedScope });
    if (!result.ok) {
      if (result.error === 'scope_mismatch') {
        throw Object.assign(
          new Error('Бронь сменила canonical account/property контур до обновления.'),
          { code: 'account_scope_mismatch' },
        );
      }
      throw new Error(result.error ?? 'Не удалось обновить бронь.');
    }
    return 'updated';
  }

  const result = await updateBookingOpsRecord(matchedBookingId, {
    guestName: guestChanged ? guestName ?? undefined : undefined,
    guestCount: guestCountChanged ? guestCount ?? undefined : undefined,
  }, { actorType: 'admin', expectedScope });
  if (!result.ok) {
    if (result.error === 'scope_mismatch') {
      throw Object.assign(
        new Error('Бронь сменила canonical account/property контур до обновления.'),
        { code: 'account_scope_mismatch' },
      );
    }
    throw new Error(result.error ?? 'Не удалось обновить бронь.');
  }
  return 'updated';
}

/** Consume the database-accepted state, never the incoming batch's rejected half. */
async function processAcceptedOtaBooking(imported:Record<string,unknown>,scope:{propertyId:string;accountId:string}|null,counters:ChannelLiveSyncCounters,warnings:ChannelImportConflict[]){
 const f=currentChannelImportWriteFence();if(!scope||!f)throw Error('import_tx_domain_lease_required');
 const importedId=text(imported.id),matched=text(imported.matched_booking_id),status=normalizeExternalBookingStatus(imported.status);
 const sourceStatus=text((imported.raw_snapshot as Record<string,unknown>|undefined)?.source_status);
 const project=async()=>{const {data,error}=await supabase.rpc('booking_cm_project_import_revisions_v1',{p_scope:f.scope,p_run_id:f.runId,p_imported_id:importedId});if(error||!data)throw Error('channel_import_revision_projection_failed');};
 if(!matched){
  if(status==='cancelled'){counters.skipped++;return;}
  const result=await createBookingFromImportedChannelBooking(importedId,{propertyId:scope.propertyId,accountId:scope.accountId});
  const intake=result.intake;
  if(intake && typeof intake==='object' && 'intakeStatus' in intake && intake.intakeStatus==='failed')throw Error('channel_import_intake_failed');
  if(result.duplicate)counters.skipped++;else if(result.created){counters.imported++;counters.created++;}else throw Error('channel_import_intake_failed');
  await project();return;
 }
 const {data:record,error}=await supabase.from('booking_ops_records').select('id,normalized_status,reservation_metadata').eq('id',matched).eq('account_id',scope.accountId).eq('property_id',scope.propertyId).maybeSingle();
 if(error||!record)throw connectionScopeMismatchError();
 const {data:verified,error:verifyError}=await supabase.rpc('booking_cm_assert_import_match_v1',{p_scope:f.scope,p_imported_id:importedId});if(verifyError||verified!==true)throw Error('channel_import_match_identity_mismatch');
 const prior=record.reservation_metadata?.channelRevisions?.[f.scope.connectionId] as {external_booking_id:string;booking_revision:number|null;contact_revision:number|null;snapshot_revision?:number|null;snapshot_absence_revision?:number|null}|undefined;
 if(prior&&prior.external_booking_id!==text(imported.external_booking_id))throw Error('channel_import_revision_lineage_conflict');
 const revision=(v:unknown)=>{if(v===null||v===undefined)return null;const n=Number(v);if(!Number.isSafeInteger(n)||n<1)throw Error('channel_import_revision_invalid');return n;};
 const bookingRev=revision(imported.external_revision),contactRev=revision(imported.contact_revision),priorBooking=revision(prior?.booking_revision),priorContact=revision(prior?.contact_revision);
 if(priorBooking!==null&&(bookingRev===null||bookingRev<priorBooking)||priorContact!==null&&(contactRev===null||contactRev<priorContact))throw Error('channel_import_revision_lineage_conflict');
 const snapshotRev=revision(imported.snapshot_revision),priorSnapshot=revision(prior?.snapshot_revision),absenceRev=revision(imported.snapshot_absence_revision),priorAbsence=revision(prior?.snapshot_absence_revision);
 const bookingFresh=!prior||bookingRev===null&&priorBooking===null&&(snapshotRev===null&&priorSnapshot===null||snapshotRev!==null&&(priorSnapshot===null||snapshotRev>priorSnapshot))||bookingRev!==null&&(priorBooking===null||bookingRev>priorBooking)||absenceRev!==null&&(priorAbsence===null||absenceRev>priorAbsence);
 const contactFresh=!prior||contactRev!==null&&(priorContact===null||contactRev>priorContact);
 if(!bookingFresh&&!contactFresh){counters.skipped++;return;}
 let changed=false;
 if(bookingFresh&&status==='cancelled'){
  if(['checked_in','checked_out'].includes(text(record.normalized_status)))throw Error('physical_lifecycle_operator_review_required');
  const outcome=await applyExternalCancellation(matched,scope);if(outcome==='cancelled'){counters.cancelled++;changed=true;}
 }else if(bookingFresh&&sourceStatus==='restored'){
  const outcome=await applyExternalRestoration(imported,warnings,scope);if(outcome==='failed')throw Error('channel_import_restore_failed');if(outcome==='restored'){counters.restored++;changed=true;}
 }
 // Cancellation/restoration and contact correction are independent. In
 // particular, a stale cancellation cannot cancel a locally active booking.
 if(contactFresh||bookingFresh&&status!=='cancelled'){
  const outcome=await applyExternalBookingUpdate(imported,warnings,scope,{booking:bookingFresh&&status!=='cancelled',contact:contactFresh});
  if(outcome==='failed')throw Error('channel_import_update_failed');if(outcome==='updated'){counters.updated++;changed=true;}
 }
 await project();if(!changed)counters.skipped++;
}

async function processImportedBookingsForLiveSync(
  connectionId: string,
  counters: ChannelLiveSyncCounters,
  warnings: ChannelImportConflict[],
  options?: {
    reservationMetadata?: Record<string, unknown> | null;
    injectFailureAfterBookingOpsCreate?: boolean;
    /** When set, only process these external booking ids (incremental delta). */
    externalBookingIds?: string[] | null;
    changeKindByExternalId?: Record<string, ChannelLiveBookingChangeKind> | null;
    /** Canonical property/account contour for Incremental Sync mutations. */
    scope?: IncrementalConnectionScope | null;
    renewLease?:()=>Promise<void>;
  },
): Promise<void> {
  const mutationScope = options?.scope?.propertyId && options?.scope?.accountId
    ? { propertyId: options.scope.propertyId, accountId: options.scope.accountId }
    : null;
  let query = supabase
    .from('booking_channel_imported_bookings')
    .select('*')
    .eq('connection_id', connectionId);
  // Explicit array (including empty) scopes processing; undefined/null = full Initial Sync set.
  if (Array.isArray(options?.externalBookingIds)) {
    if (options.externalBookingIds.length === 0) {
      return;
    }
    query = query.in('external_booking_id', options.externalBookingIds);
  }
  const { data: bookings, error } = await query;
  if (error) throw new Error(error.message);

  for (const imported of (bookings ?? []) as Record<string, unknown>[]) {
    await options?.renewLease?.();
    const matchStatus = text(imported.match_status);
    const externalStatus = normalizeExternalBookingStatus(imported.status);
    const externalId = text(imported.external_booking_id);
    const changeKind = options?.changeKindByExternalId?.[externalId]
      ?? classifyBookingChange(null, externalStatus);

    if (changeKind === 'unchanged' && !currentImportTransaction()) {
      counters.skipped += 1;
      continue;
    }

    if (matchStatus === 'possible_duplicate') {
      counters.skipped += 1;
      warnings.push({
        type: 'possible_duplicate_booking',
        severity: 'warning',
        entityId: text(imported.id),
        message: 'Возможен дубликат брони — создание пропущено.',
      });
      continue;
    }

    if (matchStatus === 'ignored') {
      counters.skipped += 1;
      continue;
    }

    const { data: object } = imported.external_object_id
      ? await supabase
        .from('booking_channel_imported_objects')
        .select('match_status,matched_property_id')
        .eq('connection_id', connectionId)
        .eq('external_object_id', imported.external_object_id)
        .maybeSingle()
      : { data: null };

    if (object && ['unmatched', 'possible_match'].includes(text(object.match_status))
      && externalStatus !== 'cancelled'
      ) {
      counters.skipped += 1;
      warnings.push({
        type: 'object_not_confirmed',
        severity: 'warning',
        entityId: text(imported.id),
        message: 'Объект не сопоставлен — бронь не создана автоматически.',
      });
      continue;
    }

    try {
      if(currentImportTransaction()){await processAcceptedOtaBooking(imported,mutationScope,counters,warnings);continue;}
      if (externalStatus === 'cancelled') {
        if (imported.matched_booking_id) {
          const outcome = await applyExternalCancellation(text(imported.matched_booking_id), mutationScope);
          if (outcome === 'cancelled') counters.cancelled += 1;
          else counters.skipped += 1;
        } else {
          counters.skipped += 1;
        }
        continue;
      }

      if (externalStatus === 'restored' || text((imported.raw_snapshot as Record<string,unknown>|undefined)?.source_status)==='restored') {
        if (imported.matched_booking_id) {
          const outcome = await applyExternalRestoration(imported, warnings, mutationScope);
          if (outcome === 'restored') {
            counters.restored += 1;
            counters.updated += 1;
          } else if (outcome === 'failed') {
            counters.failed += 1;
            counters.skipped += 1;
          } else counters.skipped += 1;
        } else if (matchStatus === 'unmatched' || !imported.matched_booking_id) {
          const created = await createBookingFromImportedChannelBooking(text(imported.id), {
            reservationMetadata: options?.reservationMetadata ?? null,
            propertyId: mutationScope?.propertyId ?? null,
            accountId: mutationScope?.accountId ?? null,
          });
          if (created.duplicate) counters.skipped += 1;
          else if (created.created) {
            counters.imported += 1;
            counters.created += 1;
            counters.restored += 1;
          } else counters.skipped += 1;
        } else {
          counters.skipped += 1;
        }
        continue;
      }

      if (imported.matched_booking_id && ['matched', 'imported_to_booking_ops'].includes(matchStatus)) {
        const outcome = await applyExternalBookingUpdate(imported, warnings, mutationScope);
        if (outcome === 'updated') counters.updated += 1;
        else if (outcome === 'failed') {
          counters.failed += 1;
          counters.skipped += 1;
        } else counters.skipped += 1;
        continue;
      }

      if (matchStatus === 'unmatched' || !imported.matched_booking_id) {
        const created = await createBookingFromImportedChannelBooking(text(imported.id), {
          reservationMetadata: options?.reservationMetadata ?? null,
          propertyId: mutationScope?.propertyId ?? null,
          accountId: mutationScope?.accountId ?? null,
        });
        if (created.duplicate) counters.skipped += 1;
        else if (created.created) {
          counters.imported += 1;
          counters.created += 1;
          if (options?.injectFailureAfterBookingOpsCreate === true) {
            throw Object.assign(
              new Error('acceptance_inject_failure_after_booking_ops_create'),
              { code: 'acceptance_inject_failure_after_booking_ops_create' },
            );
          }
        } else counters.skipped += 1;
        continue;
      }

      counters.skipped += 1;
    } catch (error) {
      counters.failed += 1;
      const code = (error as { code?: string })?.code;
      warnings.push({
        type: code === 'missing_account_id'
          ? 'cancel_missing_account'
          : code === 'account_scope_mismatch' || code === 'connection_scope_invalid'
            ? 'account_scope_mismatch'
            : 'booking_sync_failed',
        severity: 'blocker',
        entityId: text(imported.id),
        message: redactLiveCoreErrorMessage(error instanceof Error ? error.message : error),
      });
      if (
        code === 'acceptance_inject_failure_after_booking_ops_create'
        || code === 'account_scope_mismatch'
        || code === 'connection_scope_invalid'
      ) {
        throw error;
      }
    }
  }
}

async function finalizeFailedConnection(input: {
  connection: ChannelManagerConnection;
  runId: string;
  stage: ChannelLiveSyncStage;
  counters: ChannelLiveSyncCounters;
  warnings: ChannelImportConflict[];
  safeError: ChannelLiveSafeError;
  cursors: ChannelLiveProviderCursor[];
  expectedScope: ChannelManagerCanonicalScope;
  snapshotReceipt?: Record<string, unknown> | null;
}): Promise<ChannelManagerConnection> {
  const finishedAt = new Date().toISOString();
  await markRunFailedEvidence(input.runId, input.expectedScope.connectionId, {
    stage: input.stage,
    counters: input.counters,
    warnings: input.warnings,
    errors: [input.safeError],
    finishedAt,
    safeSummary: `Live Core initial sync остановлен на этапе ${input.stage}.`,
    metadata: {
      cursorPlaceholder: input.cursors,
      liveCoreCounters: input.counters,
      safeError: input.safeError,
    },
  }).catch(() => undefined);

  const patch: Record<string, unknown> = {
    status: 'import_failed',
    last_failure_at: finishedAt,
    failure_reason: input.safeError.message.slice(0, 500),
    metadata: {
      ...stripFullSnapshot(input.connection.metadata),
      liveCore: true,
      lastFailedStage: input.stage,
      lastSafeError: input.safeError,
      lastLiveCoreCounters: input.counters,
      cursorPlaceholder: input.cursors,
      liveSyncLease: { runId: input.runId, status: 'released', releasedAt: finishedAt },
      ...(input.snapshotReceipt ? { lastManualSnapshotReceipt: input.snapshotReceipt } : {}),
    },
    updated_at: finishedAt,
  };
  // Do not touch last_success_at or clear prior failure semantics incorrectly.
  let data: Record<string, unknown>;
  try {
    data = await updateConnectionWithinCanonicalScope(input.expectedScope, patch);
  } catch (error) {
    if ((error as { code?: string })?.code === 'account_scope_mismatch') return input.connection;
    throw error;
  }
  return {
    ...input.connection,
    status: text(data.status),
    lastFailureAt: nullableText(data.last_failure_at),
    failureReason: nullableText(data.failure_reason),
    metadata: (data.metadata as Record<string, unknown>) ?? input.connection.metadata,
    updatedAt: text(data.updated_at),
  };
}

// ---------------------------------------------------------------------------
// 3. One-shot initial sync engine
// ---------------------------------------------------------------------------

export async function acquireImportPropertyLock(scope: ChannelManagerCanonicalScope, runId: string) {
  if (!scope.propertyId) throw connectionScopeMismatchError();
  const { data: property, error } = await supabase.from('properties').select('account_id')
    .eq('id', scope.propertyId).maybeSingle();
  const accountId = nullableText(property?.account_id);
  if (error || !accountId || (scope.accountId && accountId !== scope.accountId)) throw connectionScopeMismatchError();
  const lockScope = 'channel-import:' + createHash('sha256')
    .update(JSON.stringify([accountId, scope.propertyId])).digest('hex');
  const args = { p_lock_scope: lockScope, p_owner_id: runId };
  const initial=await supabase.rpc('acquire_booking_ops_alert_run_lock',{...args,p_ttl_seconds:900});
  if(initial.error||initial.data!==true)throw Object.assign(Error('channel_import_property_lock_unavailable'),{code:'execution_guard'});
  const renew = async () => {
    const { data, error } = await supabase.rpc('booking_cm_renew_live_lease_v1', args);
    if (error || data !== true) throw Object.assign(new Error('channel_import_property_lock_unavailable'), { code: 'execution_guard' });
  };
  return {
    accountId,
    renew,
    async release() {
      try { await supabase.rpc('release_booking_ops_alert_run_lock', args); }
      catch { /* The lease expires independently of this process. */ }
    },
  };
}

/** The existing domain pipeline runs unchanged inside the scoped PG client. */
async function runOnChannelImportDatabase<T>(connectionId:string,work:()=>Promise<T>):Promise<T>{
 if(currentImportTransaction())return work();
 const expected=await getConnection(connectionId);
 if(!['sutochno','avito'].includes(expected.sourceId)&&!['sutochno','avito'].includes(String(expected.metadata.cm02SourceId)))return work();
 return runSutochnoImportTransaction(async()=>{
  const actual=await getConnection(connectionId);
  // Fail closed on a misconfigured database or changed connection binding.
  if(actual.id!==expected.id||actual.sourceId!==expected.sourceId||actual.provider!==expected.provider||actual.ownerSetupId!==expected.ownerSetupId||actual.propertySetupId!==expected.propertySetupId||actual.providerAccountRef!==expected.providerAccountRef||actual.metadata.accountId!==expected.metadata.accountId||actual.metadata.cm02ExternalObjectId!==expected.metadata.cm02ExternalObjectId||Date.parse(actual.updatedAt)!==Date.parse(expected.updatedAt))throw Error('channel_import_database_binding_mismatch');
  return work();
 });
}
export function runChannelManagerInitialSync(input:Parameters<typeof runChannelManagerInitialSyncRunning>[0]):Promise<ChannelLiveSyncResult>{
 return runOnChannelImportDatabase(input.connectionId,()=>runChannelManagerInitialSyncRunning(input));
}
export function runChannelManagerIncrementalSync(input:Parameters<typeof runChannelManagerIncrementalSyncRunning>[0]):Promise<ChannelLiveSyncResult>{
 return runOnChannelImportDatabase(input.connectionId,()=>runChannelManagerIncrementalSyncRunning(input));
}

async function runChannelManagerInitialSyncRunning(input: {
  connectionId: string;
  snapshot?: ManualChannelSnapshot;
  /** Server-side only. Binds a provider pull to the connection read before HTTP. */
  expectedProviderPull?: {
    scope: ChannelManagerCanonicalScope;
    externalObjectId: string;
    provider: ChannelManagerConnection['provider'];
    sourceId: string;
    providerAccountRef: string | null;
    updatedAt: string;
  };
  reuseImportedRows?: boolean;
  /** Trusted server-only normalized export; never forwarded from public request metadata. */
  providerImport?: Cm02ImportInput;
  metadata?: Record<string, unknown>;
  /** Test/harness-only: fail immediately after Booking Ops create. */
  injectFailureAfterBookingOpsCreate?: boolean;
}): Promise<ChannelLiveSyncResult> {
  if (input.metadata && findSecretPath(input.metadata)) {
    throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');
  }

  let stage: ChannelLiveSyncStage = 'acquire_guard';
  let runId: string | null = null;
  let propertyLock: Awaited<ReturnType<typeof acquireImportPropertyLock>> | undefined;
  const counters = emptyCounters();
  let warnings: ChannelImportConflict[] = [];
  let cursors: ChannelLiveProviderCursor[] = [];
  let connection = await getConnection(input.connectionId);
  let connectionScope: ChannelManagerCanonicalScope | null = null;
  let receipt: Record<string, unknown> | null = null;
  let offlineInitial: { scope: string; revision: number | null } | null = null;
  let bookingsImported = 0;

  try {
    connectionScope = await resolveChannelManagerConnectionScope(connection);
    const expectedPull = input.expectedProviderPull;
    const assertPullIdentity = (current: ChannelManagerConnection, scope: ChannelManagerCanonicalScope, initial = false) => {
      if (!expectedPull) return;
      if (current.provider !== expectedPull.provider || current.sourceId !== expectedPull.sourceId
        || current.providerAccountRef !== expectedPull.providerAccountRef
        || (current.metadata.cm02ExternalObjectId != null && current.metadata.cm02ExternalObjectId !== expectedPull.externalObjectId)
        || (initial && (!Number.isFinite(Date.parse(expectedPull.updatedAt)) || Date.parse(current.updatedAt) !== Date.parse(expectedPull.updatedAt)))
        || (['connectionId','accountId','propertyId','propertySetupId','ownerSetupId'] as const).some(k => scope[k] !== expectedPull.scope[k])) {
        throw connectionScopeMismatchError();
      }
    };
    assertPullIdentity(connection, connectionScope, true);
    await assertChannelManagerConnectionScopeCurrent(connectionScope);
    const guard = await acquireChannelLiveSyncGuard(connection.id, { expectedScope: connectionScope });
    if (!guard.ok) {
      throw Object.assign(new Error(guard.reason), { code: guard.code });
    }
    runId = guard.run.id;
    propertyLock = await acquireImportPropertyLock(connectionScope, runId);

    connection = await getConnection(connection.id);
    if (expectedPull) assertPullIdentity(connection, await resolveChannelManagerConnectionScope(connection));
    const verifyPull = async () => {
      if (!expectedPull) return;
      const current = await getConnection(connection.id);
      assertPullIdentity(current, await resolveChannelManagerConnectionScope(current));
    };
    if (expectedPull) {
      // Refuse legacy multi-object connections rather than reassign their imports.
      const { data: objects, error } = await supabase.from('booking_channel_imported_objects')
        .select('external_object_id,matched_property_setup_id,matched_property_id').eq('connection_id', connection.id).limit(2);
      if (error || !objects || objects.length > 1 || objects.some(row =>
        row.external_object_id !== expectedPull.externalObjectId
        || (row.matched_property_setup_id != null && row.matched_property_setup_id !== expectedPull.scope.propertySetupId)
        || (row.matched_property_id != null && row.matched_property_id !== expectedPull.scope.propertyId))) {
        throw connectionScopeMismatchError();
      }
    }
    stage = 'load_provider_data';
    await updateRunProgress(runId, { stage, counters });
    let adapter: ChannelManagerLiveCoreAdapter;
    if (input.providerImport) {
      // The persisted connection has one explicit source and canonical property.
      // No source selection, account or local mapping is inferred from the export.
      const cfg = validateCm02Config(input.providerImport.config);
      if (input.snapshot || input.reuseImportedRows || !connectionScope.accountId
        || cfg.connectionId !== connection.id || cfg.accountId !== connectionScope.accountId
        || cm02StorageProvider(cfg.source) !== connection.provider
        || cfg.source !== connection.metadata.cm02SourceId
        || (connection.provider === 'other' && cfg.source !== connection.sourceId)
        || cfg.providerAccountRef !== connection.providerAccountRef
        || cfg.mappings.length !== 1 || cfg.mappings[0].propertySetupId !== connectionScope.propertySetupId
        || cfg.mappings[0].externalObjectId !== connection.metadata.cm02ExternalObjectId) {
        throw Object.assign(new Error('account_scope_mismatch'),{code:'account_scope_mismatch'});
      }
      const revision = readCm02SourceRevision(input.providerImport.snapshot);
      const revisionScope = offlineRevisionScope(cfg, connectionScope.propertyId);
      const baseline = connection.metadata.cm02OfflineInitial as { scope: string; revision: number | null } | undefined;
      const cursor = readCommittedIncrementalCursor(connection.metadata);
      const committed = cursor && offlineCursorRevision(cursor.checkpoint);
      if ((cursor && (!committed || committed.scope !== revisionScope || revision === null || revision <= committed.revision))
        || (baseline && (baseline.scope !== revisionScope
          || (baseline.revision !== null && (revision === null || revision <= baseline.revision))))) {
        throw new Error('offline_snapshot_initial_revision_conflict');
      }
      offlineInitial = { scope: revisionScope, revision };
      adapter = new Cm02NormalizedExportAdapter({config:cfg,snapshot:input.providerImport.snapshot});
    } else {
      if (connection.metadata.cm02OfflineInitial || connection.metadata.cm02OfflineWriteFence || readCommittedIncrementalCursor(connection.metadata)?.checkpoint.startsWith('offline:')) {
        throw new Error('offline_snapshot_revision_required');
      }
      adapter = createChannelLiveCoreAdapter(connection.provider, {
        snapshot: input.snapshot,
        reuseImportedRows: input.reuseImportedRows === true,
        connectionId: connection.id,
      });
    }
    if (input.snapshot) receipt = snapshotReceipt(input.snapshot, runId);
    const snapshot = await adapter.loadInitialSnapshot();
    if (expectedPull && (snapshot.properties.length !== 1
      || snapshot.properties[0].externalObjectId !== expectedPull.externalObjectId
      || snapshot.properties[0].propertySetupId !== expectedPull.scope.propertySetupId
      || snapshot.bookings.some(b => b.externalObjectId !== expectedPull.externalObjectId)
      || snapshot.calendar.some(d => d.externalObjectId !== expectedPull.externalObjectId)
      || snapshot.pricing.length !== 0
      || (expectedPull.sourceId === 'sutochno' && snapshot.bookings.length !== 0))) throw connectionScopeMismatchError();
    if (input.providerImport) {
      receipt = snapshotReceipt(cm02ManualRows(snapshot), runId);
      const fence: OfflineWriteFence | null = offlineInitial?.revision != null
        ? { scope: offlineInitial.scope, revision: offlineInitial.revision,
            digest: createHash('sha256').update(stableJsonValue(snapshot)).digest('hex'), kind: 'initial' }
        : null;
      assertOfflineWriteFence(connection.metadata, fence);
      if (fence) {
        await propertyLock.renew();
        connection = await persistOfflineWriteFence(connection, connectionScope, runId, fence);
      }
    }
    cursors = snapshot.cursors;

    const skipRowImport = input.reuseImportedRows === true && !input.snapshot;

    if (!skipRowImport) {
      await propertyLock.renew();
      await verifyPull();
      stage = 'import_objects';
      await updateRunProgress(runId, { stage, counters, metadata: { cursorPlaceholder: cursors } });
      counters.objects = await importChannelObjects(connection.id, snapshot.properties.map(propertyToRow), { importRunId: runId });

      await propertyLock.renew();
      await verifyPull();
      stage = 'import_bookings';
      await updateRunProgress(runId, { stage, counters, objects: counters.objects });
      bookingsImported = await importChannelBookings(connection.id, snapshot.bookings.map(bookingToRow), { importRunId: runId, authoritativeRevision:offlineInitial?.revision??undefined,trustedContactRevisions:Boolean(input.providerImport) });

      await propertyLock.renew();
      await verifyPull();
      stage = 'import_calendar';
      await updateRunProgress(runId, { stage, counters, bookings: bookingsImported });
      counters.calendarDays = await importChannelCalendar(connection.id, snapshot.calendar.map(calendarToRow), { importRunId: runId });
      counters.prices = await importChannelCalendar(connection.id, snapshot.pricing.map(calendarToRow), { importRunId: runId, pricing: true });
      if(input.providerImport&&connection.sourceId==='avito'){
        const {data,error}=await supabase.rpc('booking_cm_fill_avito_initial_nights_v1',{p_scope:connectionScope,p_run_id:runId,p_external_object_id:input.providerImport.config.mappings[0].externalObjectId});
        if(error||typeof data!=='number'||!Number.isSafeInteger(data)||data<0)throw Error('avito_initial_occupancy_failed');
      }
    } else {
      counters.objects = snapshot.properties.length;
      bookingsImported = snapshot.bookings.length;
      counters.calendarDays = snapshot.calendar.length;
    }

    await verifyPull();
    stage = 'reconcile_properties';
    await updateRunProgress(runId, {
      stage, counters, bookings: bookingsImported, calendarDays: counters.calendarDays, prices: counters.prices,
      metadata: { cursorPlaceholder: cursors },
    });
    await reconcileImportedObjects(connection.id,runId);

    await verifyPull();
    stage = 'reconcile_bookings';
    await updateRunProgress(runId, { stage, counters });
    const reconciliation = await reconcileImportedBookings(connection.id, {
      importRunId:runId,
      externalBookingIds: expectedPull ? snapshot.bookings.map(b => b.externalBookingId) : undefined,
      propertyId: connectionScope.propertyId,
      accountId: propertyLock.accountId,
    });
    const reconciliationBlockers = reconciliation.blockers;
    warnings = [...reconciliationBlockers];
    const availabilityChecks = await auditChannelImportAvailability(connection.id, { persist: false });
    for (const check of availabilityChecks) {
      if (check.status === 'no_conflict') continue;
      warnings.push({
        type: 'availability_conflict',
        severity: check.status === 'confirmed_conflict' ? 'blocker' : 'warning',
        message: check.safeSummary,
      });
    }

    warnings.push(...await getChannelImportConflicts(connection.id));
    await propertyLock.renew();
    await verifyPull();
    stage = 'process_bookings';
    await updateRunProgress(runId, { stage, counters, warnings });
    const preAuditWarnings = warnings.length;
    const harnessMeta = input.metadata;
    const isAcceptanceHarness = harnessMeta?.acceptanceHarness === LIVE_CORE_ACCEPTANCE_HARNESS
      && typeof harnessMeta.acceptanceExecutionId === 'string'
      && harnessMeta.acceptanceExecutionId.length > 0;
    const reservationMetadata = isAcceptanceHarness
      ? buildLiveCoreAcceptanceReservationMetadata({
        acceptanceExecutionId: String(harnessMeta.acceptanceExecutionId),
        importRunId: runId,
      })
      : null;
    const processBookings = async () => {
      if (reconciliationBlockers.length) return;
      if (!connectionScope || !propertyLock) throw connectionScopeMismatchError();
      await assertChannelManagerConnectionScopeCurrent(connectionScope);
      await propertyLock.renew();
      const fenceScope={...connectionScope,accountId:propertyLock.accountId};
      if(!runId)throw Error('channel_import_run_unavailable');
      return withChannelImportWriteFence({scope:fenceScope,runId},()=>processImportedBookingsForLiveSync(
        connection.id,
        counters,
        warnings,
        {
          reservationMetadata,
          injectFailureAfterBookingOpsCreate: input.injectFailureAfterBookingOpsCreate === true,
          scope: fenceScope,
          externalBookingIds: input.providerImport || expectedPull ? snapshot.bookings.map(b => b.externalBookingId) : undefined,
          renewLease:propertyLock?.renew,
        },
      ));
    };
    if (isAcceptanceHarness && reservationMetadata) {
      await runWithLiveCoreAcceptanceCreateContext({
        acceptanceHarness: LIVE_CORE_ACCEPTANCE_HARNESS,
        acceptanceExecutionId: String(harnessMeta.acceptanceExecutionId),
        importRunId: runId,
        reservationMetadata,
      }, processBookings);
    } else {
      await processBookings();
    }

    if(!connectionScope||!propertyLock||!runId)throw connectionScopeMismatchError();
    await propertyLock.renew();
    const finalAvailability = await withChannelImportWriteFence({scope:{...connectionScope,accountId:propertyLock.accountId},runId},()=>auditChannelImportAvailability(connection.id));
    const finalConflicts = await getChannelImportConflicts(connection.id);
    warnings = [...reconciliationBlockers, ...finalConflicts, ...warnings.slice(preAuditWarnings)];
    for (const check of finalAvailability) {
      if (check.status === 'no_conflict') continue;
      warnings.push({
        type: 'availability_conflict',
        severity: check.status === 'confirmed_conflict' ? 'blocker' : 'warning',
        message: check.safeSummary,
      });
    }

    await propertyLock.renew();
    await verifyPull();
    stage = 'persist_counters';
    if (!connectionScope) throw connectionScopeMismatchError();
    await assertChannelManagerConnectionScopeCurrent(connectionScope);
    const finishedAt = new Date().toISOString();
    const status = resolveChannelLiveSyncFinalStatus(counters, warnings);

    if (status === 'failed') {
      const safeError = toChannelLiveSafeError('process_bookings', 'Initial sync завершён с blocker/ошибками обработки.', 'sync_failed');
      connection = await finalizeFailedConnection({
        connection, runId, stage: 'process_bookings', counters, warnings, safeError, cursors,
        expectedScope: connectionScope, snapshotReceipt: receipt,
      });
      const runs = await listChannelImportRuns(connection.id);
      const run = runs.find((item) => item.id === runId)!;
      return {
        run, connection, stage: 'failed', status: 'failed', counters, warnings, safeError, cursors, retryable: true,
      };
    }

    const run = await updateRunProgress(runId, {
      stage: 'completed',
      status,
      finishedAt,
      counters,
      warnings,
      objects: counters.objects,
      bookings: bookingsImported,
      calendarDays: counters.calendarDays,
      prices: counters.prices,
      safeSummary: `Live Core initial sync: импортировано ${counters.imported}, обновлено ${counters.updated}, отменено ${counters.cancelled}, пропущено ${counters.skipped}, ошибок ${counters.failed}.`,
      metadata: {
        cursorPlaceholder: cursors,
        liveCoreCounters: counters,
      },
    });

    const connectionRow = await updateConnectionWithinCanonicalScope(connectionScope, {
      status: connection.status === 'blocked' ? connection.status : 'import_ready',
      last_success_at: finishedAt,
      failure_reason: null,
      metadata: {
        ...stripFullSnapshot(connection.metadata),
        liveCore: true,
        lastSuccessfulInitialSyncAt: finishedAt,
        ...(offlineInitial ? { cm02OfflineInitial: offlineInitial } : {}),
        cursorPlaceholder: cursors,
        lastLiveCoreCounters: counters,
        liveSyncLease: { runId, status: 'released', releasedAt: finishedAt },
        ...(receipt ? { lastManualSnapshotReceipt: receipt } : {}),
      },
      updated_at: finishedAt,
    });
    connection = {
      ...connection,
      status: text(connectionRow.status),
      lastSuccessAt: nullableText(connectionRow.last_success_at),
      failureReason: null,
      metadata: (connectionRow.metadata as Record<string, unknown>) ?? connection.metadata,
      updatedAt: text(connectionRow.updated_at),
    };

    return {
      run, connection, stage: 'completed', status, counters, warnings, safeError: null, cursors, retryable: true,
    };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if(code==='account_scope_mismatch'&&!warnings.some(w=>w.type==='account_scope_mismatch'&&w.severity==='blocker')){
      warnings.push({type:'account_scope_mismatch',severity:'blocker',message:'Несоответствие контура подключения или связанной брони.'});
      // Preserve read-only diagnostics when a database fence stops import before reconciliation.
      // Never persist an availability audit or attempt repair after a scope rejection.
      if(propertyLock&&connectionScope){
        try{await assertChannelManagerConnectionScopeCurrent(connectionScope);await auditChannelImportAvailability(connection.id,{persist:false});}catch{/* Preserve the original blocker. */}
      }
    }
    const safeError = toChannelLiveSafeError(
      stage,
      error,
      code === 'execution_guard'
        || code === 'migration_missing'
        || code === 'account_scope_mismatch'
        || code === 'connection_scope_invalid'
        ? code
        : 'sync_failed',
    );
    if (runId && connectionScope) {
      connection = await finalizeFailedConnection({
        connection, runId, stage, counters, warnings, safeError, cursors,
        expectedScope: connectionScope, snapshotReceipt: receipt,
      });
    }

    const runs = runId ? await listChannelImportRuns(connection.id) : [];
    const run = runs.find((item) => item.id === runId) ?? {
      id: runId ?? '00000000-0000-4000-8000-000000000000',
      connectionId: connection.id,
      provider: connection.provider,
      status: 'failed',
      importType: 'initial_sync' as const,
      startedAt: null,
      finishedAt: new Date().toISOString(),
      importedObjectsCount: counters.objects,
      importedBookingsCount: counters.imported,
      importedCalendarDaysCount: counters.calendarDays,
      importedPricesCount: counters.prices,
      warnings,
      errors: [safeError],
      safeSummary: safeError.message,
      metadata: { liveCoreStage: stage, liveCoreCounters: counters, safeError },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    return {
      run,
      connection: await getConnection(connection.id).catch(() => connection),
      stage: 'failed',
      status: 'failed',
      counters,
      warnings,
      safeError,
      cursors,
      retryable: true,
    };
  } finally {
    await propertyLock?.release();
  }
}

export async function getChannelLiveCoreStatus(connectionId: string): Promise<ChannelLiveCoreStatus> {
  const connection = await getConnection(connectionId);
  const schema = await probeChannelLiveCoreSchema(connection.id);
  const runs = [...await listChannelImportRuns(connection.id)].sort((left, right) => {
    const leftTs = Date.parse(left.updatedAt || left.finishedAt || left.createdAt || left.startedAt || '') || 0;
    const rightTs = Date.parse(right.updatedAt || right.finishedAt || right.createdAt || right.startedAt || '') || 0;
    return rightTs - leftTs;
  });
  const latest = runs.find((run) => run.importType === 'initial_sync' || run.importType === 'incremental_sync')
    ?? runs[0]
    ?? null;
  const latestIncremental = runs.find((run) => run.importType === 'incremental_sync') ?? null;
  const counters = readCounters(latest?.metadata) ?? readCounters(connection.metadata) ?? null;
  const safeError = (latest?.metadata?.safeError as ChannelLiveSafeError | undefined)
    ?? (connection.metadata?.lastSafeError as ChannelLiveSafeError | undefined)
    ?? null;
  const stage = text(latest?.metadata?.liveCoreStage) || null;
  // Never surface raw checkpoints from run/connection metadata in public status.
  const cursors = cursorPlaceholder();

  const committed = readCommittedIncrementalCursor(connection.metadata);
  const lastSuccessfulInitialSyncAt = nullableText(connection.metadata?.lastSuccessfulInitialSyncAt)
    ?? (latest?.importType === 'initial_sync' && ['completed', 'completed_with_warnings'].includes(latest.status)
      ? latest.finishedAt
      : null);
  const lastSuccessfulIncrementalSyncAt = nullableText(connection.metadata?.lastSuccessfulIncrementalSyncAt);

  const latestWarnings = Array.isArray(latest?.warnings) ? latest!.warnings as ChannelImportConflict[] : [];
  const blockerWarning = latestWarnings.find((item) => item && typeof item === 'object' && (item as ChannelImportConflict).severity === 'blocker') as ChannelImportConflict | undefined;

  const initialSyncReady = schema.initialSyncTypeReady
    && schema.atomicRunningGuardReady
    && schema.scopedConnectionWritesReady;
  const incrementalReady = schema.schemaVersion >= 2
    && schema.incrementalSyncTypeReady
    && schema.atomicLiveSyncGuardReady
    && schema.cursorStorageReady
    && schema.atomicCommitRpcReady
    && schema.replayFinalizeRpcReady
    && schema.scopedConnectionWritesReady
    && Boolean(lastSuccessfulInitialSyncAt)
    && connection.status !== 'blocked';

  let warning: string | null = null;
  let blocker: string | null = null;
  if (!schema.ready && !initialSyncReady) blocker = schema.blocker;
  else if (connection.status === 'blocked') blocker = connection.failureReason ?? 'Подключение заблокировано.';
  else if (latest?.status === 'failed') {
    blocker = redactLiveCoreErrorMessage(
      blockerWarning?.message
        ?? safeError?.message
        ?? connection.failureReason
        ?? 'Последняя синхронизация завершилась ошибкой.',
    );
  } else if (blockerWarning) blocker = redactLiveCoreErrorMessage(blockerWarning.message);
  else if (counters?.failed) blocker = `Есть ошибки обработки броней: ${counters.failed}.`;
  else if (latestWarnings.length > 0) warning = 'Есть предупреждения сверки после sync.';
  else if (!lastSuccessfulInitialSyncAt) {
    warning = 'Incremental sync доступен только после успешного Initial Sync.';
  }

  const mapLatest = (run: ChannelImportRun | null) => (run ? {
    id: run.id,
    status: run.status,
    importType: run.importType,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    stage: text(run.metadata?.liveCoreStage) || null,
    counters: readCounters(run.metadata),
    safeError: (run.metadata?.safeError as ChannelLiveSafeError | undefined) ?? null,
  } : null);

  return {
    provider: connection.provider,
    connectionId: connection.id,
    connectionState: connection.status,
    lastSuccessfulSyncAt: connection.lastSuccessAt,
    lastSuccessfulInitialSyncAt,
    lastSuccessfulIncrementalSyncAt,
    latestRun: mapLatest(latest),
    latestIncrementalRun: mapLatest(latestIncremental),
    counters,
    warning,
    blocker,
    retryable: Boolean(safeError?.retryable ?? (latest?.status === 'failed')),
    liveCoreEnabled: initialSyncReady,
    initialSyncEnabled: initialSyncReady && connection.status !== 'blocked',
    incrementalSyncEnabled: incrementalReady,
    reconciliationReady: schema.reconciliationReady === true && connection.status !== 'blocked',
    realProviderApiEnabled: CHANNEL_PROVIDER_ADAPTERS[connection.provider]?.supports_real_api === true,
    schemaReady: schema.ready || initialSyncReady,
    schemaVersion: schema.schemaVersion,
    cursorPresent: Boolean(committed?.checkpoint),
    cursorUpdatedAt: committed?.updatedAt ?? null,
    cursorSourceRunId: committed?.sourceRunId ?? null,
    cursorCheckpointHash: committed?.checkpoint
      ? hashCursorCheckpoint(committed.checkpoint)
      : null,
    cursorPlaceholder: cursors,
  };
}

export function readCommittedIncrementalCursor(
  metadata: Record<string, unknown> | undefined,
): ChannelLiveCommittedCursor | null {
  const raw = metadata?.incrementalCursor;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const checkpoint = text(row.checkpoint);
  if (!checkpoint) return null;
  return {
    stream: 'incremental',
    checkpoint,
    batchHash: text(row.batchHash) || text(row.batch_hash) || '',
    updatedAt: text(row.updatedAt) || text(row.updated_at) || '',
    sourceRunId: text(row.sourceRunId) || text(row.source_run_id) || '',
  };
}

export function hashCommittedIncrementalCursor(
  metadata: Record<string, unknown> | undefined,
): string | null {
  const cursor = readCommittedIncrementalCursor(metadata);
  if (!cursor?.checkpoint) return null;
  return hashCursorCheckpoint(cursor.checkpoint);
}

export async function resolveIncrementalConnectionScope(
  connection: ChannelManagerConnection,
): Promise<IncrementalConnectionScope> {
  return resolveChannelManagerConnectionScope(connection);
}

async function requireSuccessfulInitialSync(connectionId: string): Promise<string> {
  const runs = await listChannelImportRuns(connectionId);
  const success = runs.find((run) => (
    run.importType === 'initial_sync'
    && ['completed', 'completed_with_warnings'].includes(run.status)
  ));
  if (!success) {
    throw Object.assign(
      new Error('Incremental sync доступен только после успешного Initial Sync.'),
      { code: 'initial_sync_required' },
    );
  }
  return success.id;
}

// ---------------------------------------------------------------------------
// 4. Live Incremental Sync v1 — one bounded delta batch, no polling/webhooks
// ---------------------------------------------------------------------------

function offlineRevisionScope(config: ReturnType<typeof validateCm02Config>, propertyId: string | null) {
  return createHash('sha256').update(stableJsonValue([config, propertyId])).digest('hex');
}

type OfflineWriteFence = { scope: string; revision: number; digest: string; kind: 'initial' | 'incremental' };

function assertOfflineWriteFence(metadata: Record<string, unknown>, next: OfflineWriteFence | null) {
  const prior = metadata.cm02OfflineWriteFence as Partial<OfflineWriteFence> | undefined;
  if (prior === undefined) return;
  if (!prior || typeof prior !== 'object' || !Number.isSafeInteger(prior.revision) || prior.revision! < 1
    || typeof prior.scope !== 'string' || !/^[a-f0-9]{64}$/.test(prior.scope)
    || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest)
    || (prior.kind !== 'initial' && prior.kind !== 'incremental')) throw new Error('offline_snapshot_write_fence_invalid');
  if (!next || prior.scope !== next.scope || next.revision < prior.revision!) throw new Error('offline_snapshot_stale');
  if (next.revision === prior.revision && (next.digest !== prior.digest || next.kind !== prior.kind)) {
    throw new Error('offline_snapshot_revision_conflict');
  }
}

/** Persist the highest revision admitted to mutate data, not merely the last
 * successful cursor. A failed or killed run may have already written rows.
 * The existing per-connection run guard and property lease must be held. */
async function persistOfflineWriteFence(connection: ChannelManagerConnection,
  scope: ChannelManagerCanonicalScope, runId: string, fence: OfflineWriteFence): Promise<ChannelManagerConnection> {
  const fresh = await getConnection(connection.id);
  const lease = fresh.metadata.liveSyncLease as { runId?: unknown; status?: unknown } | undefined;
  if (!lease || lease.runId !== runId || lease.status !== 'held') {
    throw Object.assign(new Error('offline_snapshot_write_lease_lost'), { code: 'execution_guard' });
  }
  assertOfflineWriteFence(fresh.metadata, fence);
  const {data,error}=await supabase.rpc('booking_cm_publish_offline_fence_v1',{p_scope:scope,p_run_id:runId,p_fence:fence});
  if(error||!data||typeof data!=='object')throw Error('offline_snapshot_write_fence_not_persisted');
  const row=data as Record<string,unknown>;
  const persisted = (row.metadata as Record<string, unknown> | undefined)?.cm02OfflineWriteFence;
  if (stableJsonValue(persisted) !== stableJsonValue(fence)) throw new Error('offline_snapshot_write_fence_not_persisted');
  return { ...fresh, metadata: row.metadata as Record<string, unknown>, updatedAt: text(row.updated_at) };
}

function offlineCursorRevision(checkpoint: string) {
  const match = /^offline:v2:([a-f0-9]{64}):([1-9][0-9]{0,15}):([a-f0-9]{64}):[a-f0-9]{64}$/.exec(checkpoint);
  return match && Number.isSafeInteger(Number(match[2]))
    ? { scope: match[1], revision: Number(match[2]), digest: match[3] } : null;
}

type AuthoritativeOfflineSnapshot = { snapshot: unknown; dateFrom: string; dateTo: string };

async function loadAuthoritativeOfflineBatch(
  input: AuthoritativeOfflineSnapshot, connection: ChannelManagerConnection,
  scope: ChannelManagerCanonicalScope, previousCursor: ChannelLiveCommittedCursor | null,
) {
  const { dateFrom, dateTo } = input;
  const source = connection.metadata.cm02SourceId;
  const external = connection.metadata.cm02ExternalObjectId;
  if ((source !== 'avito' && source !== 'sutochno') || connection.provider !== 'other'
    || connection.sourceId !== source || typeof external !== 'string' || !connection.providerAccountRef
    || !scope.accountId || !scope.propertyId || !normalizeDate(dateFrom) || !normalizeDate(dateTo)
    || normalizeDate(dateFrom) !== dateFrom || normalizeDate(dateTo) !== dateTo || dateFrom > dateTo) {
    throw new Error('offline_snapshot_scope_unavailable');
  }
  const config = validateCm02Config({ source, accountId: scope.accountId, connectionId: connection.id,
    providerAccountRef: connection.providerAccountRef, access: { kind: 'normalized_export' },
    mappings: [{ externalObjectId: external, propertySetupId: scope.propertySetupId }] });
  const snapshot = await new Cm02NormalizedExportAdapter({ config, snapshot: input.snapshot }).loadInitialSnapshot();
  const externalObjectId = source + ':' + external;
  if (snapshot.properties.length !== 1 || snapshot.properties[0].externalObjectId !== externalObjectId
    || [...snapshot.calendar, ...snapshot.pricing].some(row => row.date < dateFrom || row.date > dateTo)) {
    throw new Error('offline_snapshot_scope_mismatch');
  }
  const { data: object, error: objectError } = await supabase.from('booking_channel_imported_objects')
    .select('matched_property_id,matched_property_setup_id').eq('connection_id', connection.id)
    .eq('external_object_id', externalObjectId).maybeSingle();
  if (objectError || object?.matched_property_id !== scope.propertyId
    || object.matched_property_setup_id !== scope.propertySetupId) throw new Error('offline_snapshot_mapping_unavailable');

  const snapshotDigest = createHash('sha256').update(stableJsonValue([config, dateFrom, dateTo, snapshot])).digest('hex');
  const revision = readCm02SourceRevision(input.snapshot);
  const revisionScope = offlineRevisionScope(config, scope.propertyId);
  const committed = previousCursor && offlineCursorRevision(previousCursor.checkpoint);
  const baseline = connection.metadata.cm02OfflineInitial as { scope: string; revision: number | null } | undefined;
  if (revision === null || (previousCursor && (!committed || committed.scope !== revisionScope))
    || !baseline || baseline.scope !== revisionScope || !Number.isSafeInteger(baseline.revision)
    || revision <= baseline.revision!) {
    throw new Error('offline_snapshot_freshness_unavailable');
  }
  const fence: OfflineWriteFence = { scope: revisionScope, revision, digest: snapshotDigest, kind: 'incremental' };
  assertOfflineWriteFence(connection.metadata, fence);
  if (committed && revision <= committed.revision) {
    if (revision === committed.revision && snapshotDigest === committed.digest) return { replayed: true, revisionScope } as const;
    throw new Error(revision === committed.revision ? 'offline_snapshot_revision_conflict' : 'offline_snapshot_stale');
  }
  const checkpointPrefix = `offline:v2:${revisionScope}:${revision}:${snapshotDigest}:`;

  if (source === 'sutochno') {
    const coverageEnd = new Date(Date.parse(dateTo) + 86_400_000).toISOString().slice(0, 10);
    // Redeliver cancellation even if a failed run already stored its row.
    const { data, error } = await supabase.from('booking_channel_imported_bookings')
      .select('external_booking_id,checkin_date,checkout_date,status')
      .eq('connection_id', connection.id).eq('provider', connection.provider)
      .eq('external_object_id', externalObjectId).gte('checkin_date', dateFrom).lte('checkout_date', coverageEnd)
      .limit(MAX_INCREMENTAL_BATCH_ROWS + 1);
    if (error || !data || data.length > MAX_INCREMENTAL_BATCH_ROWS) throw new Error('offline_snapshot_history_unavailable');
    const seen = new Set(snapshot.bookings.map(row => row.externalBookingId));
    for (const row of data) {
      if (seen.has(row.external_booking_id)||row.status==='cancelled') continue;
      snapshot.bookings.push({ externalBookingId: row.external_booking_id, externalObjectId,
        checkInDate: row.checkin_date, checkOutDate: row.checkout_date, status: 'cancelled', changeKind: 'cancelled', snapshotAbsent:true });
    }
  }
  const currentCursor = previousCursor ? { stream: 'incremental' as const, checkpoint: previousCursor.checkpoint } : null;
  const checkpoint = checkpointPrefix + createHash('sha256').update(currentCursor?.checkpoint ?? '').digest('hex');
  const batch = validateManualChannelIncrementalDelta({
    currentCursor, nextCursor: { stream: 'incremental', checkpoint },
    bookings: snapshot.bookings.map(row => ({ ...bookingToRow(row), changeKind: row.changeKind })),
    calendar: snapshot.calendar.map(calendarToRow), pricing: snapshot.pricing.map(calendarToRow),
  },{trustedContactRevisions:true});
  return { replayed: false, batch, revisionScope, fence, coverage: { externalObjectId, dateFrom, dateTo } } as const;
}

async function runChannelManagerIncrementalSyncRunning(input: {
  connectionId: string;
  delta?: ManualChannelIncrementalDelta;
  authoritativeOfflineSnapshot?: AuthoritativeOfflineSnapshot;
  metadata?: Record<string, unknown>;
  limit?: number;
}): Promise<ChannelLiveSyncResult> {
  if (input.metadata && findSecretPath(input.metadata)) {
    throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');
  }
  if (findSecretPath(input.delta)) {
    throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');
  }

  if (Boolean(input.delta) === Boolean(input.authoritativeOfflineSnapshot)) throw new Error('incremental_input_required');
  if (input.authoritativeOfflineSnapshot && input.limit !== undefined) throw new Error('offline_snapshot_limit_unsupported');
  const validatedBatch = input.delta ? validateManualChannelIncrementalDelta(input.delta) : null;

  let stage: ChannelLiveSyncStage = 'queued';
  let runId: string | null = null;
  let propertyLock: Awaited<ReturnType<typeof acquireImportPropertyLock>> | undefined;
  const counters = emptyCounters();
  let warnings: ChannelImportConflict[] = [];
  let cursors: ChannelLiveProviderCursor[] = cursorPlaceholder();
  let connection = await getConnection(input.connectionId);
  let previousCursor = readCommittedIncrementalCursor(connection.metadata);
  let cursorCommitted = false;
  let connectionScope: IncrementalConnectionScope | null = null;

  try {
    connectionScope = await resolveIncrementalConnectionScope(connection);
    const scope = connectionScope;
    await assertChannelManagerConnectionScopeCurrent(scope);

    if (connection.status === 'blocked') {
      throw Object.assign(new Error(connection.failureReason ?? 'Подключение заблокировано.'), { code: 'connection_blocked' });
    }

    const schema = await probeChannelLiveCoreSchema(connection.id);
    if (
      schema.schemaVersion < 2
      || !schema.incrementalSyncTypeReady
      || !schema.atomicLiveSyncGuardReady
      || !schema.cursorStorageReady
      || !schema.atomicCommitRpcReady
      || !schema.replayFinalizeRpcReady
      || !schema.scopedConnectionWritesReady
    ) {
      throw Object.assign(new Error(schema.blocker ?? LIVE_CORE_INCREMENTAL_MIGRATION_BLOCKER), { code: 'migration_missing' });
    }

    if ((validatedBatch?.bookings.length || input.authoritativeOfflineSnapshot) && (!scope.propertyId || !scope.accountId)) {
      throw Object.assign(
        new Error('Для booking mutations нужны canonical propertyId и accountId подключения.'),
        { code: 'connection_scope_invalid' },
      );
    }

    await requireSuccessfulInitialSync(connection.id);

    stage = 'load_cursor';
    previousCursor = readCommittedIncrementalCursor(connection.metadata);
    if (validatedBatch && (connection.metadata.cm02OfflineInitial || connection.metadata.cm02OfflineWriteFence || previousCursor?.checkpoint.startsWith('offline:')
      || validatedBatch.nextCursor.checkpoint?.startsWith('offline:'))) {
      throw new Error('offline_snapshot_revision_required');
    }
    if (input.authoritativeOfflineSnapshot) {
      stage = 'load_incremental_batch';
      // Reject stale or ambiguous uploads before a run or lease is written.
      // Re-read under the guard before using the resulting delta.
      await loadAuthoritativeOfflineBatch(input.authoritativeOfflineSnapshot, connection, scope, previousCursor);
    }
    const protocol = validatedBatch && assertFailClosedIncrementalCursorProtocol(previousCursor, validatedBatch);

    if (protocol?.kind === 'replay') {
      const runs = await listChannelImportRuns(connection.id);
      const lastSuccess = runs.find((run) => (
        run.importType === 'incremental_sync'
        && ['completed', 'completed_with_warnings'].includes(run.status)
      ));
      const run = lastSuccess ?? {
        id: previousCursor?.sourceRunId || '00000000-0000-4000-8000-000000000000',
        connectionId: connection.id,
        provider: connection.provider,
        status: 'completed' as const,
        importType: 'incremental_sync' as const,
        startedAt: null,
        finishedAt: previousCursor?.updatedAt ?? null,
        importedObjectsCount: 0,
        importedBookingsCount: 0,
        importedCalendarDaysCount: 0,
        importedPricesCount: 0,
        warnings: [],
        errors: [],
        safeSummary: 'Incremental sync replay (no side effects).',
        metadata: {
          liveCore: true,
          liveCoreStage: 'completed',
          liveCoreCounters: emptyCounters(),
          ...buildSafeIncrementalCursorMetadata({
            cursorPresent: true,
            cursorCheckpointHash: previousCursor?.checkpoint
              ? hashCursorCheckpoint(previousCursor.checkpoint)
              : null,
            sourceRunId: previousCursor?.sourceRunId ?? null,
            updatedAt: previousCursor?.updatedAt ?? null,
            replayed: true,
            batchHashPrefix: previousCursor?.batchHash
              ? previousCursor.batchHash.slice(0, 16)
              : null,
          }),
        },
        createdAt: previousCursor?.updatedAt ?? new Date().toISOString(),
        updatedAt: previousCursor?.updatedAt ?? new Date().toISOString(),
      };

      return {
        run,
        connection,
        stage: 'completed',
        status: 'completed',
        counters: emptyCounters(),
        warnings: [],
        safeError: null,
        cursors: cursorPlaceholder(),
        retryable: true,
        cursorCommitted: true,
        committedCursor: previousCursor,
        replayed: true,
      };
    }

    stage = 'acquire_guard';
    const guard = await acquireChannelLiveSyncGuard(connection.id, {
      importType: 'incremental_sync',
      expectedScope: scope,
    });
    if (!guard.ok) {
      throw Object.assign(new Error(guard.reason), { code: guard.code });
    }
    runId = guard.run.id;
    propertyLock = await acquireImportPropertyLock(scope, runId);
    connection = await getConnection(connection.id);
    previousCursor = readCommittedIncrementalCursor(connection.metadata);
    if (validatedBatch && (connection.metadata.cm02OfflineInitial || connection.metadata.cm02OfflineWriteFence || previousCursor?.checkpoint.startsWith('offline:')
      || validatedBatch.nextCursor.checkpoint?.startsWith('offline:'))) {
      throw new Error('offline_snapshot_revision_required');
    }
    // Re-assert after guard in case another commit landed between pre-guard check and lease hold.
    if (input.authoritativeOfflineSnapshot) stage = 'load_incremental_batch';
    const offline = input.authoritativeOfflineSnapshot
      ? await loadAuthoritativeOfflineBatch(input.authoritativeOfflineSnapshot, connection, scope, previousCursor)
      : null;
    const candidate = offline?.replayed === false ? offline.batch : validatedBatch;
    const replay = offline?.replayed === true
      || (candidate && assertFailClosedIncrementalCursorProtocol(previousCursor, candidate).kind === 'replay');

    if (replay) {
      const finishedAt = new Date().toISOString();
      const safeRunMetadata = {
        liveCore: true,
        ...(offline ? { offlineRevisionScope: offline.revisionScope } : {}),
        liveCoreCounters: emptyCounters(),
        ...buildSafeIncrementalCursorMetadata({
          cursorPresent: Boolean(previousCursor?.checkpoint),
          cursorCheckpointHash: previousCursor?.checkpoint
            ? hashCursorCheckpoint(previousCursor.checkpoint)
            : null,
          sourceRunId: previousCursor?.sourceRunId ?? null,
          updatedAt: previousCursor?.updatedAt ?? null,
          replayed: true,
          batchHashPrefix: previousCursor?.batchHash
            ? previousCursor.batchHash.slice(0, 16)
            : null,
        }),
      };
      await assertChannelManagerConnectionScopeCurrent(scope);
      const { data: replayData, error: replayError } = await supabase.rpc(
        'channel_manager_complete_incremental_replay_scoped_v1',
        {
          p_connection_id: connection.id,
          p_expected_scope: connectionScopeToRpc(scope),
          p_run_id: runId,
          p_expected_checkpoint: previousCursor?.checkpoint ?? null,
          p_expected_batch_hash: previousCursor?.batchHash || null,
          p_finished_at: finishedAt,
          p_safe_run_metadata: safeRunMetadata,
        },
      );
      const replayPayload = replayData && typeof replayData === 'object'
        ? replayData as { success?: boolean; code?: string; message?: string }
        : null;
      if (replayError || !replayPayload || replayPayload.success !== true) {
        const code = text(replayPayload?.code) || 'cursor_commit_failed';
        const message = text(replayPayload?.message)
          || text(replayError?.message)
          || 'Не удалось атомарно завершить incremental replay.';
        throw Object.assign(new Error(message), { code });
      }

      await assertChannelManagerConnectionScopeCurrent(scope);
      connection = await getConnection(connection.id);
      const preserved = readCommittedIncrementalCursor(connection.metadata);
      const runs = await listChannelImportRuns(connection.id);
      const run = runs.find((item) => item.id === runId)!;
      return {
        run,
        connection,
        stage: 'completed',
        status: 'completed',
        counters: emptyCounters(),
        warnings: [],
        safeError: null,
        cursors: cursorPlaceholder(),
        retryable: true,
        cursorCommitted: true,
        committedCursor: preserved,
        replayed: true,
      };
    }

    if (!candidate) throw new Error('incremental_input_required');
    if (offline?.replayed === false) {
      await propertyLock.renew();
      connection = await persistOfflineWriteFence(connection, scope, runId, offline.fence);
    }
    const nextCheckpoint = candidate.nextCursor.checkpoint!;
    const currentCheckpoint = candidate.currentCursor?.checkpoint ?? null;
    const batchHash = computeIncrementalBatchHash(candidate);

    await updateRunProgress(runId, {
      stage: 'load_cursor',
      counters,
      metadata: buildSafeIncrementalCursorMetadata({
        cursorPresent: Boolean(previousCursor?.checkpoint),
        cursorCheckpointHash: previousCursor?.checkpoint
          ? hashCursorCheckpoint(previousCursor.checkpoint)
          : null,
        currentCursorHash: currentCheckpoint ? hashCursorCheckpoint(currentCheckpoint) : null,
        nextCursorHash: hashCursorCheckpoint(nextCheckpoint),
        hasMore: candidate.hasMore,
        sourceRunId: previousCursor?.sourceRunId ?? null,
        updatedAt: previousCursor?.updatedAt ?? null,
        replayed: false,
        batchHashPrefix: previousCursor?.batchHash
          ? previousCursor.batchHash.slice(0, 16)
          : null,
      }),
    });

    stage = 'load_incremental_batch';
    await updateRunProgress(runId, { stage, counters });
    const batch = offline ? candidate : await new ManualChannelLiveIncrementalAdapter(input.delta!).loadIncrementalBatch({
      cursor: previousCursor ? { stream: 'incremental', checkpoint: previousCursor.checkpoint } : null,
      limit: input.limit,
    });
    cursors = cursorPlaceholder();

    await propertyLock.renew();
    stage = 'import_bookings';
    await updateRunProgress(runId, {
      stage,
      counters,
      metadata: buildSafeIncrementalCursorMetadata({
        cursorPresent: Boolean(previousCursor?.checkpoint),
        cursorCheckpointHash: previousCursor?.checkpoint
          ? hashCursorCheckpoint(previousCursor.checkpoint)
          : null,
        currentCursorHash: currentCheckpoint ? hashCursorCheckpoint(currentCheckpoint) : null,
        nextCursorHash: hashCursorCheckpoint(nextCheckpoint),
        hasMore: batch.hasMore,
        sourceRunId: runId,
        replayed: false,
        batchHashPrefix: batchHash.slice(0, 16),
      }),
    });
    const atomicSutochno=offline?.replayed===false&&connection.sourceId==='sutochno';
    const bookingsImported = atomicSutochno?batch.bookings.length:batch.bookings.length > 0
      ? await importChannelBookings(connection.id, batch.bookings.map(bookingToRow), { importRunId: runId, authoritativeRevision:offline?.replayed===false?offline.fence.revision:undefined,trustedContactRevisions:Boolean(offline) })
      : 0;

    await propertyLock.renew();
    stage = 'import_calendar';
    await updateRunProgress(runId, { stage, counters, bookings: bookingsImported });
    if (offline?.replayed === false) {
      await replaceChannelCalendarSnapshot(scope, offline.coverage, {
        calendar: batch.calendar.map(calendarToRow), pricing: batch.pricing.map(calendarToRow),
      }, runId, { ...offline.fence, kind: 'incremental' },atomicSutochno?batch.bookings.map(bookingToRow):undefined);
      if(connection.sourceId==='avito'){
        const external=connection.metadata.cm02ExternalObjectId;
        if(typeof external!=='string')throw Error('offline_snapshot_calendar_scope_mismatch');
        const {data,error}=await supabase.rpc('booking_cm_fill_avito_initial_nights_v1',{p_scope:scope,p_run_id:runId,p_external_object_id:external});
        if(error||typeof data!=='number'||!Number.isSafeInteger(data)||data<0)throw Error('avito_accepted_occupancy_failed');
      }
      counters.calendarDays = batch.calendar.length;
      counters.prices = batch.pricing.length;
    } else {
      counters.calendarDays = batch.calendar.length > 0
        ? await importChannelCalendar(connection.id, batch.calendar.map(calendarToRow), { importRunId: runId }) : 0;
      counters.prices = batch.pricing.length > 0
        ? await importChannelCalendar(connection.id, batch.pricing.map(calendarToRow), { importRunId: runId, pricing: true }) : 0;
    }

    stage = 'reconcile_bookings';
    await updateRunProgress(runId, {
      stage, counters, bookings: bookingsImported, calendarDays: counters.calendarDays, prices: counters.prices,
    });
    const reconcileResult = await reconcileImportedBookings(connection.id, {
      importRunId:runId,
      connectionId: connection.id,
      externalBookingIds: batch.bookings.map((item) => item.externalBookingId),
      propertyId: scope.propertyId,
      accountId: scope.accountId,
    });
    if (reconcileResult.blockers.length > 0) {
      warnings = [...warnings, ...reconcileResult.blockers];
      const safeError = toChannelLiveSafeError(
        'reconcile_bookings',
        'Incremental sync остановлен: сопоставление вне контура подключения.',
        'account_scope_mismatch',
      );
      connection = await finalizeFailedIncrementalConnection({
        connection, runId, stage: 'reconcile_bookings', counters, warnings, safeError, cursors, previousCursor,
        expectedScope: scope,
      });
      const runs = await listChannelImportRuns(connection.id);
      const run = runs.find((item) => item.id === runId)!;
      return {
        run, connection, stage: 'failed', status: 'failed', counters, warnings, safeError, cursors,
        retryable: true, cursorCommitted: false, committedCursor: previousCursor, replayed: false,
      };
    }

    await propertyLock.renew();
    stage = 'process_booking_changes';
    await updateRunProgress(runId, { stage, counters });
    const changeKindByExternalId: Record<string, ChannelLiveBookingChangeKind> = {};
    for (const booking of batch.bookings) {
      changeKindByExternalId[booking.externalBookingId] = booking.changeKind;
    }
    await withChannelImportWriteFence({scope:{...scope,accountId:propertyLock.accountId},runId},()=>processImportedBookingsForLiveSync(connection.id, counters, warnings, {
      externalBookingIds: batch.bookings.map((item) => item.externalBookingId),
      changeKindByExternalId,
      scope,
      renewLease:propertyLock?.renew,
    }));

    await propertyLock.renew();
    stage = 'audit_availability';
    await updateRunProgress(runId, { stage, counters, warnings });
    const availabilityChecks = await withChannelImportWriteFence({scope:{...scope,accountId:propertyLock.accountId},runId},()=>auditChannelImportAvailability(connection.id));
    const conflictWarnings = await getChannelImportConflicts(connection.id);
    warnings = [...warnings, ...conflictWarnings];
    for (const check of availabilityChecks) {
      if (check.status === 'no_conflict') continue;
      warnings.push({
        type: 'availability_conflict',
        severity: check.status === 'confirmed_conflict' ? 'blocker' : 'warning',
        message: check.safeSummary,
      });
    }

    stage = 'persist_counters';
    const status = resolveChannelLiveSyncFinalStatus(counters, warnings);
    if (status === 'failed') {
      const safeError = toChannelLiveSafeError('process_booking_changes', 'Incremental sync завершён с blocker/ошибками обработки.', 'sync_failed');
      connection = await finalizeFailedIncrementalConnection({
        connection, runId, stage: 'process_booking_changes', counters, warnings, safeError, cursors, previousCursor,
        expectedScope: scope,
      });
      const runs = await listChannelImportRuns(connection.id);
      const run = runs.find((item) => item.id === runId)!;
      return {
        run, connection, stage: 'failed', status: 'failed', counters, warnings, safeError, cursors,
        retryable: true, cursorCommitted: false, committedCursor: previousCursor, replayed: false,
      };
    }

    await propertyLock.renew();
    stage = 'commit_cursor';
    const finishedAt = new Date().toISOString();
    const safeRunMetadata = {
      liveCore: true,
      ...(offline ? { offlineRevisionScope: offline.revisionScope } : {}),
      liveCoreCounters: counters,
      ...buildSafeIncrementalCursorMetadata({
        cursorPresent: true,
        cursorCheckpointHash: hashCursorCheckpoint(nextCheckpoint),
        currentCursorHash: currentCheckpoint ? hashCursorCheckpoint(currentCheckpoint) : null,
        nextCursorHash: hashCursorCheckpoint(nextCheckpoint),
        hasMore: batch.hasMore,
        sourceRunId: runId,
        updatedAt: finishedAt,
        replayed: false,
        batchHashPrefix: batchHash.slice(0, 16),
      }),
    };
    await updateRunProgress(runId, {
      stage,
      counters,
      warnings,
      metadata: safeRunMetadata,
    });

    await assertChannelManagerConnectionScopeCurrent(scope);
    const { data: commitData, error: commitError } = await supabase.rpc(
      'channel_manager_commit_incremental_sync_scoped_v1',
      {
        p_connection_id: connection.id,
        p_expected_scope: connectionScopeToRpc(scope),
        p_run_id: runId,
        p_expected_previous_checkpoint: previousCursor?.checkpoint ?? null,
        p_expected_previous_batch_hash: previousCursor?.batchHash || null,
        p_new_checkpoint: nextCheckpoint,
        p_new_batch_hash: batchHash,
        p_finished_at: finishedAt,
        p_status: status,
        p_counters: counters,
        p_safe_run_metadata: safeRunMetadata,
        p_warnings: warnings,
        p_safe_summary: `Live Core incremental sync: создано ${counters.created}, обновлено ${counters.updated}, отменено ${counters.cancelled}, восстановлено ${counters.restored}, пропущено ${counters.skipped}, ошибок ${counters.failed}.`,
        p_bookings: bookingsImported,
        p_calendar_days: counters.calendarDays,
        p_prices: counters.prices,
      },
    );

    const commitPayload = commitData && typeof commitData === 'object'
      ? commitData as { success?: boolean; code?: string; message?: string }
      : null;
    if (commitError || !commitPayload || commitPayload.success !== true) {
      const code = text(commitPayload?.code) || 'cursor_commit_failed';
      const message = text(commitPayload?.message)
        || text(commitError?.message)
        || 'Не удалось атомарно зафиксировать incremental cursor.';
      throw Object.assign(new Error(message), { code });
    }

    await assertChannelManagerConnectionScopeCurrent(scope);
    cursorCommitted = true;
    connection = await getConnection(connection.id);
    const committed = readCommittedIncrementalCursor(connection.metadata);
    const runs = await listChannelImportRuns(connection.id);
    const run = runs.find((item) => item.id === runId)!;

    return {
      run,
      connection,
      stage: 'completed',
      status,
      counters,
      warnings,
      safeError: null,
      cursors,
      retryable: true,
      cursorCommitted: true,
      committedCursor: committed,
      replayed: false,
    };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if(code==='account_scope_mismatch'&&!warnings.some(w=>w.type==='account_scope_mismatch'&&w.severity==='blocker')){
      warnings.push({type:'account_scope_mismatch',severity:'blocker',message:'Несоответствие контура подключения или связанной брони.'});
    }
    const safeError = toChannelLiveSafeError(
      stage,
      error,
      code === 'execution_guard'
        || code === 'migration_missing'
        || code === 'initial_sync_required'
        || code === 'account_scope_mismatch'
        || code === 'connection_scope_invalid'
        || code === 'connection_blocked'
        || code === 'cursor_protocol_violation'
        || code === 'cursor_replay_mismatch'
        || code === 'cursor_commit_failed'
        || code === 'stale_expected_cursor'
        || code === 'incremental_capability_missing'
        ? code
        : 'sync_failed',
    );
    if (runId && connectionScope) {
      connection = await finalizeFailedIncrementalConnection({
        connection, runId, stage, counters, warnings, safeError, cursors, previousCursor,
        expectedScope: connectionScope,
      });
    }

    const runs = runId ? await listChannelImportRuns(connection.id) : [];
    const run = runs.find((item) => item.id === runId) ?? {
      id: runId ?? '00000000-0000-4000-8000-000000000000',
      connectionId: connection.id,
      provider: connection.provider,
      status: 'failed',
      importType: 'incremental_sync' as const,
      startedAt: null,
      finishedAt: new Date().toISOString(),
      importedObjectsCount: counters.objects,
      importedBookingsCount: counters.imported,
      importedCalendarDaysCount: counters.calendarDays,
      importedPricesCount: counters.prices,
      warnings,
      errors: [safeError],
      safeSummary: safeError.message,
      metadata: {
        liveCoreStage: stage,
        liveCoreCounters: counters,
        safeError,
        ...buildSafeIncrementalCursorMetadata({
          cursorPresent: Boolean(previousCursor?.checkpoint),
          cursorCheckpointHash: previousCursor?.checkpoint
            ? hashCursorCheckpoint(previousCursor.checkpoint)
            : null,
          sourceRunId: previousCursor?.sourceRunId ?? null,
          updatedAt: previousCursor?.updatedAt ?? null,
          replayed: false,
        }),
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    return {
      run,
      connection: await getConnection(connection.id).catch(() => connection),
      stage: 'failed',
      status: 'failed',
      counters,
      warnings,
      safeError,
      cursors,
      retryable: true,
      cursorCommitted: false,
      committedCursor: previousCursor,
      replayed: false,
    };
  } finally {
    await propertyLock?.release();
  }
}

async function finalizeFailedIncrementalConnection(input: {
  connection: ChannelManagerConnection;
  runId: string;
  stage: ChannelLiveSyncStage;
  counters: ChannelLiveSyncCounters;
  warnings: ChannelImportConflict[];
  safeError: ChannelLiveSafeError;
  cursors: ChannelLiveProviderCursor[];
  previousCursor: ChannelLiveCommittedCursor | null;
  expectedScope: ChannelManagerCanonicalScope;
}): Promise<ChannelManagerConnection> {
  const finishedAt = new Date().toISOString();
  await markRunFailedEvidence(input.runId, input.expectedScope.connectionId, {
    stage: input.stage,
    counters: input.counters,
    warnings: input.warnings,
    errors: [input.safeError],
    finishedAt,
    safeSummary: `Live Core incremental sync остановлен на этапе ${input.stage}.`,
    metadata: {
      liveCoreCounters: input.counters,
      safeError: input.safeError,
      cursorRetained: true,
      ...buildSafeIncrementalCursorMetadata({
        cursorPresent: Boolean(input.previousCursor?.checkpoint),
        cursorCheckpointHash: input.previousCursor?.checkpoint
          ? hashCursorCheckpoint(input.previousCursor.checkpoint)
          : null,
        sourceRunId: input.previousCursor?.sourceRunId ?? null,
        updatedAt: input.previousCursor?.updatedAt ?? null,
        replayed: false,
        batchHashPrefix: input.previousCursor?.batchHash
          ? input.previousCursor.batchHash.slice(0, 16)
          : null,
      }),
    },
  }).catch(() => undefined);

  // Preserve previous committed cursor — never advance on failure.
  const patch: Record<string, unknown> = {
    status: 'import_failed',
    last_failure_at: finishedAt,
    failure_reason: input.safeError.message.slice(0, 500),
    metadata: {
      ...stripFullSnapshot(input.connection.metadata),
      liveCore: true,
      lastFailedStage: input.stage,
      lastSafeError: input.safeError,
      lastLiveCoreCounters: input.counters,
      ...(input.previousCursor ? { incrementalCursor: input.previousCursor } : {}),
      liveSyncLease: { runId: input.runId, status: 'released', releasedAt: finishedAt, importType: 'incremental_sync' },
    },
    updated_at: finishedAt,
  };
  let data: Record<string, unknown>;
  try {
    data = await updateConnectionWithinCanonicalScope(input.expectedScope, patch);
  } catch (error) {
    if ((error as { code?: string })?.code === 'account_scope_mismatch') return input.connection;
    throw error;
  }
  return {
    ...input.connection,
    status: text(data.status),
    lastFailureAt: nullableText(data.last_failure_at),
    failureReason: nullableText(data.failure_reason),
    metadata: (data.metadata as Record<string, unknown>) ?? input.connection.metadata,
    updatedAt: text(data.updated_at),
  };
}
