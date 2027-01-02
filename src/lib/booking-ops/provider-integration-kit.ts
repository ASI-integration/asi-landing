import 'server-only';
/**
 * ASI-GLOBAL-PROVIDER-INTEGRATION-02 — Minimal 5-product server integration kit.
 *
 * Connects ALREADY-DEVELOPED adapters to the standard server contour WITHOUT
 * weakening any guard (`shadow`, `writes_disabled`, `dry_run`, `guardExternalEffect`),
 * WITHOUT duplicating Astra's SQL/reader/cabinet contour, and WITHOUT binding
 * real provider credentials or accounts before separate owner + Sol GO.
 */
import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  rejectLiveCoreOutboundWrite,
  runChannelManagerInitialSync,
  type ChannelLiveSyncResult,
} from './channel-manager-live-core';
import {
  findSecretPath,
  getChannelManagerConnectionStatus,
  type ManualChannelSnapshot,
} from './channel-manager-access-import';
import { assertChannelManagerConnectionScopeCurrent, resolveChannelManagerConnectionScope, type ChannelManagerCanonicalScope } from './channel-manager-scope';
import { getSession } from '@/lib/auth';
import { resolveAccountIdForUser } from '@/lib/accounts';
import type { ChannelManagerConnection } from './channel-manager-access-import';
import { createAvitoReadTransportForCurrentAccount } from './channel-manager-avito-http-transport';
import {
  assertOfficialAvitoBookingStatus,
  avitoExclusiveEndDays,
  rublesToMinor,
  type AvitoOfficialBooking,
  type AvitoOfficialItem,
} from './channel-manager-avito-contract';
import { fetchConfiguredIcal676 } from './provider-ingress-676';
import { parseSutochnoIcal } from './channel-manager-sutochno-schema-validator';
import { sutochnoExclusiveEndDays } from './channel-manager-sutochno-contract';
import {
  reconcileBatch,
  type BatchPayment,
  type ExpectedStay,
  type OtaLine,
  type OtaScope,
  type PayoutSplit,
  type Snapshot,
} from './ota-settlement';
import { minor677, sha677 } from './reconciliation-deposits-677';
import { resolveBookingAutomationRolloutMode } from './booking-automation-rollout';
import { isTelegramOutboundDryRun } from '@/lib/communication/telegram-outbound-safe-mode';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_TAG_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_IMPORT_ROWS = 2000;
const MAX_LIVE_SNAPSHOT_ROWS = 500;
const MAX_CSV_BYTES = 512_000;

export const PROVIDER_INTEGRATION_KIT_SCHEMA = 'asi.provider_integration_kit.v1' as const;
export const SUTOCHNO_ICAL_ALLOWED_ROOT_DOMAIN = 'sutochno.ru' as const;

export type AvitoReadTransportLike = {
  listItems(page?: number, perPage?: number): Promise<unknown>;
  getItem(itemId: number): Promise<unknown>;
  getBookings(itemId: number, dateStart: string, dateEnd: string, withUnpaid?: boolean): Promise<unknown>;
};

export type AvitoReadOnlyPullInput = {
  connectionId: string;
  dateStart: string;
  dateEnd: string;
};

export type AvitoReadOnlyPullDeps = {
  transportFactory?: (avitoAccountId: string, credentialId: string) => Promise<AvitoReadTransportLike>;
  syncRunner?: typeof runChannelManagerInitialSync;
  env?: NodeJS.ProcessEnv;
};

export type SutochnoIcalReadOnlyPullInput = {
  connectionId: string;
};

export type SutochnoIcalReadOnlyPullDeps = {
  fetcher?: typeof fetch;
  syncRunner?: typeof runChannelManagerInitialSync;
  env?: NodeJS.ProcessEnv;
};

type DeclaredCoverage = OtaScope & { asOf: string; complete: true };
export type FinancialCoverage = Record<'expected' | 'statement' | 'allocation' | 'bank', DeclaredCoverage>;
export type ReadOnlyFinancialReconcileInput = {
  coverage: FinancialCoverage;
  scope: OtaScope;
  asOf: string;
  expectedRows: readonly ExpectedStay[];
  statementRows?: readonly OtaLine[];
  statementCsv?: string;
  allocationRows?: readonly PayoutSplit[];
  allocationCsv?: string;
  bankRows?: readonly BatchPayment[];
  bankCsv?: string;
};

export type ReadOnlyFinancialReconcileResult = {
  schema: 'asi.readonly_financial_statement_reconcile.v1';
  readOnly: true;
  paidCalls: 0;
  ledgerMutated: false;
  payoutsExecuted: 0;
  scope: OtaScope;
  asOf: string;
  bankVerified: false;
  evidenceStatus: 'UNVERIFIED_USER_UPLOAD';
  settlementClassification: 'CALCULATED_NOT_BANK_VERIFIED' | 'REVIEW_REQUIRED';
  status: 'matched' | 'pending' | 'review';
  reportHash: string;
  rows: ReturnType<typeof reconcileBatch>['rows'];
  exceptions: ReturnType<typeof reconcileBatch>['exceptions'];
};

function requireCondition(ok: unknown, code: string): asserts ok {
  if (!ok) {
    throw Object.assign(new Error(code), { code });
  }
}

// Operator-owned configuration, never connection metadata or client input.
type PilotScope = {
  connectionId: string; accountId: string; propertyId: string;
  propertySetupId: string; ownerSetupId: string; providerAccountRef: string;
};
type AvitoBinding = PilotScope & { avitoAccountId: string; credentialId: string; itemId: number };
type SutochnoBinding = PilotScope & { icalUrl: string; externalObjectId: string };
const scopeKeys = ['connectionId', 'accountId', 'propertyId', 'propertySetupId', 'ownerSetupId'] as const;

function parsePilotBinding<T extends AvitoBinding | SutochnoBinding>(raw: string | undefined, provider: 'avito' | 'sutochno'): T {
  const code = 'provider_pilot_binding_unavailable';
  let v: unknown;
  try { requireCondition(raw && raw.length <= 8192, code); v = JSON.parse(raw); } catch { throw Object.assign(new Error(code), { code }); }
  requireCondition(v && typeof v === 'object' && !Array.isArray(v), code);
  const x = v as Record<string, unknown>;
  const extra = provider === 'avito' ? ['avitoAccountId', 'credentialId', 'itemId'] : ['icalUrl', 'externalObjectId'];
  const keys = [...scopeKeys, 'providerAccountRef', ...extra];
  requireCondition(Object.keys(x).length === keys.length && Object.keys(x).every(k => keys.includes(k)), code);
  requireCondition(scopeKeys.every(k => typeof x[k] === 'string' && UUID_RE.test(x[k] as string)), code);
  requireCondition(typeof x.providerAccountRef === 'string' && SAFE_TAG_RE.test(x.providerAccountRef), code);
  if (provider === 'avito') {
    requireCondition(typeof x.avitoAccountId === 'string' && UUID_RE.test(x.avitoAccountId)
      && typeof x.credentialId === 'string' && UUID_RE.test(x.credentialId)
      && typeof x.itemId === 'number' && Number.isSafeInteger(x.itemId) && x.itemId > 0, code);
  } else {
    requireCondition(typeof x.externalObjectId === 'string' && SAFE_TAG_RE.test(x.externalObjectId)
      && typeof x.icalUrl === 'string', code);
    assertSutochnoIcalUrlAllowlisted(x.icalUrl);
  }
  return x as unknown as T;
}

export async function assertProviderActorScope(scope: ChannelManagerCanonicalScope): Promise<void> {
  const session = await getSession();
  requireCondition(session.userId && scope.accountId && scope.propertyId, 'provider_actor_scope_mismatch');
  requireCondition(await resolveAccountIdForUser(session.userId) === scope.accountId, 'provider_actor_scope_mismatch');
}

async function resolvePilotScope(binding: PilotScope, provider: 'avito' | 'sutochno', requestedId: string) {
  requireCondition(requestedId === binding.connectionId, 'provider_pilot_scope_mismatch');
  const connection = await getChannelManagerConnectionStatus(requestedId);
  requireCondition(connection !== null, 'connection_not_found');
  requireCondition(connection.provider === 'other' && connection.sourceId === provider
    && connection.providerAccountRef === binding.providerAccountRef, 'provider_pilot_scope_mismatch');
  const scope = await resolveChannelManagerConnectionScope(connection);
  const externalObjectId = provider === 'avito'
    ? `avito:${(binding as AvitoBinding).itemId}`
    : ((binding as SutochnoBinding).externalObjectId.startsWith('sutochno:')
      ? (binding as SutochnoBinding).externalObjectId : `sutochno:${(binding as SutochnoBinding).externalObjectId}`);
  requireCondition(connection.metadata?.cm02ExternalObjectId == null || connection.metadata.cm02ExternalObjectId === externalObjectId, 'provider_pilot_scope_mismatch');
  requireCondition(scopeKeys.every(k => scope[k] === binding[k]), 'provider_pilot_scope_mismatch');
  await assertProviderActorScope(scope);
  return { connection, scope };
}

function pullExpectation(connection: ChannelManagerConnection, scope: ChannelManagerCanonicalScope, externalObjectId: string) {
  return { scope, externalObjectId, provider: connection.provider, sourceId: connection.sourceId, providerAccountRef: connection.providerAccountRef, updatedAt: connection.updatedAt };
}

async function assertPilotUnchanged(binding: PilotScope, provider: 'avito' | 'sutochno', connection: ChannelManagerConnection, scope: ChannelManagerCanonicalScope) {
  const current = await resolvePilotScope(binding, provider, connection.id);
  requireCondition(Number.isFinite(Date.parse(connection.updatedAt)) && Date.parse(current.connection.updatedAt) === Date.parse(connection.updatedAt), 'provider_pilot_scope_changed');
  await assertChannelManagerConnectionScopeCurrent(scope);
}

function assertOnlyFields(input: object, allowed: readonly string[], code: string) {
  requireCondition(Object.keys(input).every(k => allowed.includes(k)), code);
}

function assertDateWindow(start: string, end: string) {
  assertIsoDate(start, 'avito_invalid_date_range');
  assertIsoDate(end, 'avito_invalid_date_range');
  requireCondition(start < end && Date.parse(end) - Date.parse(start) <= 366 * 86400000, 'avito_invalid_date_range');
}

function assertIsoDate(value: string, code: string): string {
  requireCondition(typeof value === 'string' && ISO_DATE_RE.test(value), code);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  requireCondition(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value, code);
  return value;
}

function assertUtcIsoTimestamp(value: string, code: string): string {
  requireCondition(
    typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
    code,
  );
  return value;
}

function assertSafeNonNegativeKopecks(raw: string, code: string): number {
  const trimmed = raw.trim();
  requireCondition(/^(0|[1-9]\d{0,14})$/.test(trimmed), code);
  const big = minor677(trimmed);
  requireCondition(big >= BigInt(0) && big <= BigInt(Number.MAX_SAFE_INTEGER), code);
  return Number(big);
}

/** Outbound writes to OTA remain strictly blocked in this integration kit. */
export async function rejectProviderOutboundWrite(operation: 'prices' | 'availability'): Promise<never> {
  return rejectLiveCoreOutboundWrite(operation);
}

// ---------------------------------------------------------------------------
// 1. Avito Read-Only Live Core Bridge (writes_disabled, server-bound scope)
// ---------------------------------------------------------------------------

export function mapAvitoBookingsToManualSnapshot(input: {
  items: readonly AvitoOfficialItem[];
  bookingsByItemId: Readonly<Record<string, readonly AvitoOfficialBooking[]>>;
  propertySetupId: string;
  dateStart: string;
  dateEnd: string;
}): {
  snapshot: ManualChannelSnapshot;
  financeFacts: Array<{
    externalBookingId: string;
    grossMinor: number | null;
    prepaymentAvitoCommissionMinor: number | null;
    commissionSource: 'safe_deposit.tax';
    payoutMinor: null;
  }>;
  guestContactCandidates: Array<{
    externalBookingId: string;
    guestSafeName: string | null;
    autoMerge: false;
  }>;
} {
  assertDateWindow(input.dateStart, input.dateEnd);
  requireCondition(Boolean(input.propertySetupId?.trim()), 'property_setup_required');

  const objects: NonNullable<ManualChannelSnapshot['objects']> = [];
  const bookings: NonNullable<ManualChannelSnapshot['bookings']> = [];
  const calendar: NonNullable<ManualChannelSnapshot['calendar']> = [];
  const financeFacts: Array<{
    externalBookingId: string;
    grossMinor: number | null;
    prepaymentAvitoCommissionMinor: number | null;
    commissionSource: 'safe_deposit.tax';
    payoutMinor: null;
  }> = [];
  const guestContactCandidates: Array<{
    externalBookingId: string;
    guestSafeName: string | null;
    autoMerge: false;
  }> = [];

  requireCondition(input.items.length === 1, 'avito_single_listing_required');
  const itemKey = String(input.items[0]?.id);
  requireCondition(Object.keys(input.bookingsByItemId).length === 1
    && Object.hasOwn(input.bookingsByItemId, itemKey)
    && Array.isArray(input.bookingsByItemId[itemKey])
    && input.bookingsByItemId[itemKey].length <= MAX_LIVE_SNAPSHOT_ROWS, 'avito_bookings_payload_invalid');
  const seenBookings = new Set<string>();

  for (const item of input.items) {
    requireCondition(Boolean(item) && Number.isSafeInteger(item.id) && item.id > 0, 'avito_listing_id_invalid');
    const extObjId = `avito:${item.id}`;


    objects.push({
      external_object_id: extObjId,
      property_setup_id: input.propertySetupId,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `Avito #${item.id}`,
      status: typeof item.status === 'string' ? item.status : 'active',
    });

    const bookedNights = new Set<string>();
    const rawBookings = input.bookingsByItemId[String(item.id)] ?? [];
    for (const b of rawBookings) {
      const bookingId = String(b.avito_booking_id ?? '').trim();
      requireCondition(SAFE_TAG_RE.test(bookingId), 'avito_booking_id_invalid');
      const extBookingId = `avito:${bookingId}`;
      requireCondition(!seenBookings.has(extBookingId), 'avito_duplicate_booking');
      seenBookings.add(extBookingId);

      assertIsoDate(b.check_in, 'avito_invalid_booking_dates');
      assertIsoDate(b.check_out, 'avito_invalid_booking_dates');
      requireCondition(b.check_in < b.check_out
        && Date.parse(b.check_out) - Date.parse(b.check_in) <= 366 * 86400000
        && b.check_in < input.dateEnd && b.check_out > input.dateStart, 'avito_invalid_booking_dates');

      const officialStatus = assertOfficialAvitoBookingStatus(b.status);
      const mappedStatus =
        officialStatus === 'canceled'
          ? 'cancelled'
          : officialStatus === 'active'
            ? 'confirmed'
            : officialStatus === 'pending'
              ? 'new'
              : 'unknown';

      const revisionHash = sha677(
        JSON.stringify({
          id: bookingId,
          check_in: b.check_in,
          check_out: b.check_out,
          status: officialStatus,
          base_price: b.base_price ?? null,
          safe_deposit: b.safe_deposit ?? null,
          guest_count: b.guest_count ?? null,
        }),
      );

      bookings.push({
        external_booking_id: extBookingId,
        external_object_id: extObjId,
        checkin_date: b.check_in,
        checkout_date: b.check_out,
        guest_count: typeof b.guest_count === 'number' && Number.isInteger(b.guest_count) && b.guest_count > 0 ? b.guest_count : undefined,
        status: mappedStatus,
        source_status: officialStatus,
        external_revision: revisionHash.slice(0, 24),
        guest_safe_name: typeof b.contact?.name === 'string' && b.contact.name.trim() ? b.contact.name.trim().slice(0, 80) : undefined,
      });

      if (mappedStatus !== 'cancelled' && mappedStatus !== 'unknown') {
        for (const night of avitoExclusiveEndDays(b.check_in, b.check_out)) {
          if (night >= input.dateStart && night < input.dateEnd) bookedNights.add(night);
        }
      }

      financeFacts.push({
        externalBookingId: extBookingId,
        grossMinor: typeof b.base_price === 'number' && Number.isFinite(b.base_price) && b.base_price >= 0 ? (rublesToMinor(b.base_price) ?? null) : null,
        prepaymentAvitoCommissionMinor:
          typeof b.safe_deposit?.tax === 'number' && Number.isFinite(b.safe_deposit.tax) && b.safe_deposit.tax >= 0
            ? (rublesToMinor(b.safe_deposit.tax) ?? null)
            : null,
        commissionSource: 'safe_deposit.tax',
        payoutMinor: null,
      });

      guestContactCandidates.push({
        externalBookingId: extBookingId,
        guestSafeName: typeof b.contact?.name === 'string' && b.contact.name.trim() ? b.contact.name.trim().slice(0, 80) : null,
        autoMerge: false,
      });
    }

    for (const day of [...bookedNights].sort()) {
      calendar.push({
        external_object_id: extObjId,
        date: day,
        availability_status: 'booked',
      });
    }
  }

  return {
    snapshot: { objects, bookings, calendar, pricing: [] },
    financeFacts,
    guestContactCandidates,
  };
}

export async function pullAvitoReadOnlyToLiveCore(
  input: AvitoReadOnlyPullInput,
  deps: AvitoReadOnlyPullDeps = {},
): Promise<{
  provider: 'avito';
  readOnly: true;
  writesDisabled: true;
  writeCode: typeof CHANNEL_MANAGER_WRITES_DISABLED_CODE;
  itemsCount: number;
  bookingsCount: number;
  financeFactsCount: number;
  syncResult: ChannelLiveSyncResult;
}> {
  const env = deps.env ?? process.env;
  guardExternalEffect('avito.readOnlyLiveCoreBridge');
  requireCondition(env.ASI_AVITO_READ_ONLY_PILOT_ENABLED === 'true', 'avito_read_admission_closed');
  requireCondition(UUID_RE.test(input.connectionId), 'connection_id_invalid');
  assertOnlyFields(input, ['connectionId', 'dateStart', 'dateEnd'], 'provider_client_binding_forbidden');
  assertDateWindow(input.dateStart, input.dateEnd);

  const binding = parsePilotBinding<AvitoBinding>(env.ASI_AVITO_READ_ONLY_BINDING_JSON, 'avito');
  const { connection, scope } = await resolvePilotScope(binding, 'avito', input.connectionId);
  const factory = deps.transportFactory ?? createAvitoReadTransportForCurrentAccount;
  const transport = await factory(binding.avitoAccountId, binding.credentialId);
  const item = (await transport.getItem(binding.itemId)) as AvitoOfficialItem;
  requireCondition(item && item.id === binding.itemId, 'avito_listing_binding_mismatch');
  const raw = (await transport.getBookings(binding.itemId, input.dateStart, input.dateEnd, true)) as Record<string, unknown>;
  // Pinned GET contract contains bookings (no cursor); do not consume a partial or unknown envelope.
  requireCondition(raw && Array.isArray(raw.bookings) && Object.keys(raw).every(k => k === 'bookings'), 'avito_bookings_payload_invalid');
  const items = [item];
  const bookingsByItemId = { [String(binding.itemId)]: raw.bookings as AvitoOfficialBooking[] };
  await assertPilotUnchanged(binding, 'avito', connection, scope);

  const mapped = mapAvitoBookingsToManualSnapshot({
    items,
    bookingsByItemId,
    propertySetupId: scope.propertySetupId,
    dateStart: input.dateStart,
    dateEnd: input.dateEnd,
  });

  const syncRunner = deps.syncRunner ?? runChannelManagerInitialSync;
  const syncResult = await syncRunner({
    connectionId: input.connectionId,
    snapshot: mapped.snapshot,
    expectedProviderPull: pullExpectation(connection, scope, mapped.snapshot.objects![0].external_object_id as string),
    metadata: {
      source: 'avito_read_only_http_bridge',
      readOnly: true,
      writesDisabled: true,
      dateStart: input.dateStart,
      dateEnd: input.dateEnd,
      payoutMinor: null,
      commissionSource: 'safe_deposit.tax',
    },
  });

  return {
    provider: 'avito',
    readOnly: true,
    writesDisabled: true,
    writeCode: CHANNEL_MANAGER_WRITES_DISABLED_CODE,
    itemsCount: items.length,
    bookingsCount: mapped.snapshot.bookings?.length ?? 0,
    financeFactsCount: mapped.financeFacts.length,
    syncResult,
  };
}

// ---------------------------------------------------------------------------
// 2. Sutochno.ru iCal Read-Only Live Core Bridge (allowlist HTTPS, no writes)
// ---------------------------------------------------------------------------

export function assertSutochnoIcalUrlAllowlisted(rawUrl: string): { url: string; hostname: string } {
  requireCondition(typeof rawUrl === 'string' && rawUrl.trim().length > 0, 'sutochno_ical_url_invalid');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw Object.assign(new Error('sutochno_ical_url_invalid'), { code: 'sutochno_ical_url_invalid' });
  }
  const host = parsed.hostname.toLowerCase();
  const isSutochnoHost =
    host === SUTOCHNO_ICAL_ALLOWED_ROOT_DOMAIN || host.endsWith(`.${SUTOCHNO_ICAL_ALLOWED_ROOT_DOMAIN}`);
  requireCondition(
    parsed.protocol === 'https:' && isSutochnoHost && !parsed.username && !parsed.password && !parsed.port && !parsed.hash,
    'sutochno_ical_url_not_allowlisted',
  );
  return { url: parsed.toString(), hostname: host };
}

export function mapSutochnoIcalToManualSnapshot(input: {
  rawIcal: string;
  externalObjectId: string;
  propertySetupId: string;
  propertyTitle?: string;
}): {
  snapshot: ManualChannelSnapshot;
  financeFacts: readonly never[];
  ratesCount: 0;
  autoMerge: false;
  eventsCount: number;
} {
  requireCondition(SAFE_TAG_RE.test(input.externalObjectId), 'sutochno_external_object_id_invalid');
  requireCondition(Boolean(input.propertySetupId?.trim()), 'property_setup_required');

  const doc = parseSutochnoIcal(input.rawIcal);
  const extObjId = input.externalObjectId.startsWith('sutochno:')
    ? input.externalObjectId
    : `sutochno:${input.externalObjectId}`;

  const bookedNights = new Set<string>();
  requireCondition(doc.events.length <= MAX_IMPORT_ROWS, 'sutochno_ical_size_limit');
  for (const ev of doc.events) {
    // iCal proves occupied days only, not a reservation or financial event.
    if (ev.status === 'CANCELLED') continue;
    requireCondition(Date.parse(ev.dtend) - Date.parse(ev.dtstart) <= 366 * 86400000, 'sutochno_ical_date_range');
    for (const day of sutochnoExclusiveEndDays(ev.dtstart, ev.dtend)) bookedNights.add(day);
    requireCondition(bookedNights.size <= MAX_LIVE_SNAPSHOT_ROWS, 'sutochno_ical_size_limit');
  }

  return {
    snapshot: {
      objects: [
        {
          external_object_id: extObjId,
          property_setup_id: input.propertySetupId,
          title: input.propertyTitle?.trim() || `Sutochno ${input.externalObjectId}`,
          status: 'active',
        },
      ],
      bookings: [],
      calendar: [...bookedNights].sort().map((date) => ({
        external_object_id: extObjId,
        date,
        availability_status: 'blocked' as const,
      })),
      pricing: [],
    },
    financeFacts: [],
    ratesCount: 0,
    autoMerge: false,
    eventsCount: doc.events.length,
  };
}

export async function pullSutochnoIcalReadOnlyToLiveCore(
  input: SutochnoIcalReadOnlyPullInput,
  deps: SutochnoIcalReadOnlyPullDeps = {},
): Promise<{
  provider: 'sutochno';
  mode: 'ical_read_only';
  readOnly: true;
  writesDisabled: true;
  writeCode: typeof CHANNEL_MANAGER_WRITES_DISABLED_CODE;
  eventsCount: number;
  ratesCount: 0;
  financeFactsCount: 0;
  syncResult: ChannelLiveSyncResult;
}> {
  const env = deps.env ?? process.env;
  guardExternalEffect('sutochno.icalReadOnlyBridge');
  requireCondition(env.ASI_SUTOCHNO_ICAL_READ_ONLY_ENABLED === 'true', 'sutochno_ical_read_admission_closed');
  requireCondition(UUID_RE.test(input.connectionId), 'connection_id_invalid');

  assertOnlyFields(input, ['connectionId'], 'provider_client_binding_forbidden');
  const binding = parsePilotBinding<SutochnoBinding>(env.ASI_SUTOCHNO_ICAL_READ_ONLY_BINDING_JSON, 'sutochno');
  const { url, hostname } = assertSutochnoIcalUrlAllowlisted(binding.icalUrl);
  const { connection, scope } = await resolvePilotScope(binding, 'sutochno', input.connectionId);
  let rawIcal: string;
  try { rawIcal = await fetchConfiguredIcal676(url, hostname, deps.fetcher ?? fetch); }
  catch { throw Object.assign(new Error('sutochno_ical_fetch_failed'), { code: 'sutochno_ical_fetch_failed' }); }
  const mapped = mapSutochnoIcalToManualSnapshot({
    rawIcal,
    externalObjectId: binding.externalObjectId,
    propertySetupId: scope.propertySetupId,
  });
  await assertPilotUnchanged(binding, 'sutochno', connection, scope);

  const syncRunner = deps.syncRunner ?? runChannelManagerInitialSync;
  const syncResult = await syncRunner({
    connectionId: input.connectionId,
    snapshot: mapped.snapshot,
    expectedProviderPull: pullExpectation(connection, scope, mapped.snapshot.objects![0].external_object_id as string),
    metadata: {
      source: 'sutochno_ical_read_only_bridge',
      readOnly: true,
      writesDisabled: true,
      autoMerge: false,
      financeFacts: [],
    },
  });

  return {
    provider: 'sutochno',
    mode: 'ical_read_only',
    readOnly: true,
    writesDisabled: true,
    writeCode: CHANNEL_MANAGER_WRITES_DISABLED_CODE,
    eventsCount: mapped.eventsCount,
    ratesCount: 0,
    financeFactsCount: 0,
    syncResult,
  };
}

// ---------------------------------------------------------------------------
// 3. Financial Statement & Bank Statement Read-Only Import & Reconciliation
// ---------------------------------------------------------------------------

function splitStrictCsvLines(rawCsv: string, expectedHeader: readonly string[], codePrefix: string): string[][] {
  requireCondition(typeof rawCsv === 'string' && Buffer.byteLength(rawCsv, 'utf8') <= MAX_CSV_BYTES, `${codePrefix}_size_limit`);
  const lines = rawCsv
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  requireCondition(lines.length >= 1 && lines.length - 1 <= MAX_IMPORT_ROWS, `${codePrefix}_row_limit`);
  const sep = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const header = lines[0].split(sep).map((cell) => cell.trim());
  requireCondition(
    header.length === expectedHeader.length && expectedHeader.every((col, idx) => header[idx] === col),
    `${codePrefix}_header_invalid`,
  );
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(sep).map((cell) => cell.trim());
    requireCondition(cells.length === expectedHeader.length, `${codePrefix}_row_columns_invalid`);
    rows.push(cells);
  }
  return rows;
}

/** Strict CSV format: transferId,amountKopecks,currency */
export function parseBankStatementCsv(rawCsv: string, expectedCurrency = 'RUB'): BatchPayment[] {
  const rows = splitStrictCsvLines(rawCsv, ['transferId', 'amountKopecks', 'currency'], 'bank_csv');
  const seen = new Set<string>();
  return rows.map(([transferId, amountRaw, currency]) => {
    requireCondition(SAFE_TAG_RE.test(transferId) && !seen.has(transferId), 'bank_line_ambiguous');
    requireCondition(currency === expectedCurrency, 'bank_currency_mismatch');
    seen.add(transferId);
    return { transferId, amount: assertSafeNonNegativeKopecks(amountRaw, 'bank_amount_invalid') };
  });
}

/** Strict CSV format: transferId,reference,amountKopecks,batchTotalKopecks */
export function parseOtaAllocationCsv(rawCsv: string): PayoutSplit[] {
  const rows = splitStrictCsvLines(
    rawCsv,
    ['transferId', 'reference', 'amountKopecks', 'batchTotalKopecks'],
    'allocation_csv',
  );
  const byTransfer = new Map<string, { amount: number; parts: Array<{ reference: string; amount: number }> }>();
  for (const [transferId, reference, partRaw, totalRaw] of rows) {
    requireCondition(SAFE_TAG_RE.test(transferId) && SAFE_TAG_RE.test(reference), 'allocation_invalid');
    const partAmt = assertSafeNonNegativeKopecks(partRaw, 'allocation_invalid');
    const totalAmt = assertSafeNonNegativeKopecks(totalRaw, 'allocation_invalid');
    const existing = byTransfer.get(transferId);
    if (existing) {
      requireCondition(existing.amount === totalAmt, 'allocation_ambiguous');
      existing.parts.push({ reference, amount: partAmt });
    } else {
      byTransfer.set(transferId, { amount: totalAmt, parts: [{ reference, amount: partAmt }] });
    }
  }
  return [...byTransfer.entries()].map(([transferId, entry]) => ({
    transferId,
    amount: entry.amount,
    parts: entry.parts,
  }));
}

/** Strict CSV format: reference,status,grossKopecks,refundKopecks,commissionKopecks,payoutKopecks,debtKopecks */
export function parseOtaStatementCsv(rawCsv: string): OtaLine[] {
  const rows = splitStrictCsvLines(
    rawCsv,
    ['reference', 'status', 'grossKopecks', 'refundKopecks', 'commissionKopecks', 'payoutKopecks', 'debtKopecks'],
    'statement_csv',
  );
  return rows.map(([reference, status, gross, refund, commission, payout, debt]) => {
    requireCondition(SAFE_TAG_RE.test(reference), 'statement_reference_invalid');
    requireCondition(status === 'booked' || status === 'cancelled', 'statement_status_invalid');
    return {
      reference,
      status,
      gross: assertSafeNonNegativeKopecks(gross, 'statement_amount_invalid'),
      refund: assertSafeNonNegativeKopecks(refund, 'statement_amount_invalid'),
      commission: assertSafeNonNegativeKopecks(commission, 'statement_amount_invalid'),
      payout: assertSafeNonNegativeKopecks(payout, 'statement_amount_invalid'),
      debt: assertSafeNonNegativeKopecks(debt, 'statement_amount_invalid'),
    };
  });
}

export function runReadOnlyFinancialStatementReconcile(
  input: ReadOnlyFinancialReconcileInput,
): ReadOnlyFinancialReconcileResult {
  requireCondition(!findSecretPath(input), 'secret_material_rejected');
  requireCondition(input.scope.currency === 'RUB', 'unsupported_currency');
  assertUtcIsoTimestamp(input.asOf, 'invalid_as_of');
  requireCondition(UUID_RE.test(input.scope.accountId) && UUID_RE.test(input.scope.propertyId)
    && SAFE_TAG_RE.test(input.scope.channel), 'statement_scope_or_cutoff');
  requireCondition(input.coverage && typeof input.coverage === 'object', 'statement_coverage_required');
  const packetNames = ['expected', 'statement', 'allocation', 'bank'] as const;
  requireCondition(Object.keys(input.coverage).length === packetNames.length, 'statement_coverage_required');
  for (const key of packetNames) {
    const packet = input.coverage[key];
    requireCondition(packet && Object.keys(packet).length === 6 && packet.complete === true
      && packet.asOf === input.asOf
      && (['accountId', 'propertyId', 'channel', 'currency'] as const).every(k => packet[k] === input.scope[k]), 'statement_scope_or_cutoff');
  }
  requireCondition((input.statementCsv !== undefined) !== (input.statementRows !== undefined)
    && (input.allocationCsv !== undefined) !== (input.allocationRows !== undefined)
    && (input.bankCsv !== undefined) !== (input.bankRows !== undefined), 'statement_ambiguous_input');

  const statementRows = input.statementCsv !== undefined
    ? parseOtaStatementCsv(input.statementCsv)
    : input.statementRows;
  const allocationRows = input.allocationCsv !== undefined
    ? parseOtaAllocationCsv(input.allocationCsv)
    : input.allocationRows;
  const bankRows = input.bankCsv !== undefined
    ? parseBankStatementCsv(input.bankCsv, input.scope.currency)
    : input.bankRows;

  requireCondition(Array.isArray(input.expectedRows), 'expected_rows_required');
  requireCondition(Array.isArray(statementRows), 'statement_rows_required');
  requireCondition(Array.isArray(allocationRows), 'allocation_rows_required');
  requireCondition(Array.isArray(bankRows), 'bank_rows_required');

  requireCondition([input.expectedRows, statementRows, allocationRows, bankRows].every(rows => rows.length <= MAX_IMPORT_ROWS)
    && allocationRows.every(row => row && Array.isArray(row.parts) && row.parts.length <= MAX_IMPORT_ROWS)
    && allocationRows.reduce((n, row) => n + row.parts.length, 0) <= MAX_IMPORT_ROWS, 'statement_size_limit');
  const makeSnap = <T,>(key: keyof FinancialCoverage, rows: readonly T[]): Snapshot<T> => ({
    ...input.coverage[key], rows,
  });

  const batchReport = reconcileBatch(
    makeSnap('expected', input.expectedRows),
    makeSnap('statement', statementRows),
    makeSnap('allocation', allocationRows),
    makeSnap('bank', bankRows),
  );

  // Matching uploaded arithmetic is not independent bank evidence.
  const bankVerified = false as const;
  const settlementClassification =
    batchReport.status === 'review' || batchReport.exceptions.length > 0
      ? 'REVIEW_REQUIRED'
      : 'CALCULATED_NOT_BANK_VERIFIED';

  const reportHash = sha677(
    JSON.stringify({
      scope: input.scope,
      asOf: input.asOf,
      status: batchReport.status,
      settlementClassification,
      evidenceStatus: 'UNVERIFIED_USER_UPLOAD',
      rows: batchReport.rows,
      exceptions: batchReport.exceptions,
    }),
  );

  return {
    schema: 'asi.readonly_financial_statement_reconcile.v1',
    readOnly: true,
    paidCalls: 0,
    ledgerMutated: false,
    payoutsExecuted: 0,
    scope: input.scope,
    asOf: input.asOf,
    bankVerified,
    evidenceStatus: 'UNVERIFIED_USER_UPLOAD',
    settlementClassification,
    status: batchReport.status,
    reportHash,
    rows: batchReport.rows,
    exceptions: batchReport.exceptions,
  };
}

// ---------------------------------------------------------------------------
// 4. Minimal 5-Product Readiness & Safety Invariants Status
// ---------------------------------------------------------------------------

export function getMinimalProviderIntegrationKitStatus(env: NodeJS.ProcessEnv = process.env) {
  const automationMode = resolveBookingAutomationRolloutMode(env.BOOKING_OPS_AUTOMATION_MODE);
  const telegramDryRun = isTelegramOutboundDryRun();
  const bindingConfigured = (provider: 'avito' | 'sutochno') => {
    try {
      parsePilotBinding(provider === 'avito' ? env.ASI_AVITO_READ_ONLY_BINDING_JSON : env.ASI_SUTOCHNO_ICAL_READ_ONLY_BINDING_JSON, provider);
      return true;
    } catch { return false; }
  };
  const avitoBindingConfigured = bindingConfigured('avito');
  const sutochnoBindingConfigured = bindingConfigured('sutochno');
  const avitoReadEnabled = env.ASI_AVITO_READ_ONLY_PILOT_ENABLED === 'true' && avitoBindingConfigured;
  const sutochnoIcalEnabled = env.ASI_SUTOCHNO_ICAL_READ_ONLY_ENABLED === 'true' && sutochnoBindingConfigured;

  return Object.freeze({
    schema: PROVIDER_INTEGRATION_KIT_SCHEMA,
    paidCalls: 0 as const,
    writesDisabled: true as const,
    writeCode: CHANNEL_MANAGER_WRITES_DISABLED_CODE,
    sqlDuplicationForbidden: true as const,
    safety: {
      automationMode,
      shadowPreserved: automationMode === 'shadow',
      telegramDryRun,
      avitoReadOnlyEnabled: avitoReadEnabled,
      avitoBindingConfigured,
      sutochnoBindingConfigured,
      sutochnoIcalReadOnlyEnabled: sutochnoIcalEnabled,
      outboundOtaWritesAllowed: false as const,
      outboundPaymentsAllowed: false as const,
      mvdExternalSendDisabled: true as const,
    },
    products: {
      locationRu: {
        dadataConfigured: Boolean((env.DADATA_API_KEY ?? '').trim()),
        twogisConfigured: Boolean((env.TWOGIS_CATALOG_API_KEY ?? '').trim()),
        osmOverpassEnabled: true,
        nasaPowerEnabled: true,
        sutochnoOffersSnapshotConfigured: Boolean(
          (env.ASI_LOCATION_SUTOCHNO_SNAPSHOT_FILE ?? '').trim()
          && (env.ASI_LOCATION_SUTOCHNO_APPROVAL_FILE ?? '').trim(),
        ),
        foreignScrapingBlockedForRu: env.ASI_ALLOW_FOREIGN_SCRAPING_FOR_RU !== 'true',
      },
      guestCommunications: {
        primaryChannel: 'telegram' as const,
        webhookRoute: '/api/telegram/webhook',
        supportWebhookRoute: '/api/telegram/support-webhook',
        webhookSecretReady: (env.TELEGRAM_WEBHOOK_SECRET?.trim().length ?? 0) >= 24,
        dryRunActive: telegramDryRun,
      },
      bookingManagementFinance: {
        automationMode,
        statementReconcileAction: 'preview_financial_statement_reconcile',
        readOnlyOnly: true as const,
      },
      channelManager: {
        writerPhase: 'external_only' as const,
        avitoReadOnlyAction: 'run_avito_readonly_pull',
        sutochnoIcalReadOnlyAction: 'run_sutochno_ical_readonly_pull',
        writePrices: false as const,
        writeAvailability: false as const,
      },
      remoteManagement: {
        workerLinksRoute: '/api/dashboard/booking-ops/[id]/worker-links',
        workerLinksEnabled: true as const,
        smartLockAdapter: 'manual_only' as const,
        mvdRegistration: 'manual_only_RU_MVD_EXTERNAL_SEND_DISABLED' as const,
      },
    },
  });
}
