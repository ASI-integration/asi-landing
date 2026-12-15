import { currentChannelImportWriteFence } from './channel-manager-write-fence';
import { createHash, randomUUID } from 'node:crypto';
import { supabase } from '@/lib/supabase';
import type { BookingOpsCommunicationIntent, BookingOpsCommunicationPurpose } from './types';

export const AVAILABILITY_CONFLICT_STATUSES = [
  'no_conflict', 'possible_conflict', 'confirmed_conflict', 'missing_data', 'failed', 'dry_run',
] as const;
export type AvailabilityConflictStatus = (typeof AVAILABILITY_CONFLICT_STATUSES)[number];
export type AvailabilityCheckType =
  | 'pre_intake' | 'pre_confirmation' | 'pre_autorun' | 'channel_import'
  | 'manual_review' | 'communication_guard' | 'batch';
export type AvailabilityHoldSource =
  | 'booking_intake' | 'pilot_autorun' | 'channel_import' | 'operator' | 'manual_block' | 'internal';

export type AvailabilityConflict = {
  type: 'booking' | 'active_hold' | 'manual_block' | 'channel_booking' | 'channel_calendar';
  id: string;
  severity: 'possible' | 'confirmed';
};

export type AvailabilityCheckResult = {
  id: string | null;
  status: AvailabilityConflictStatus;
  propertySetupId: string | null;
  propertyId: string | null;
  bookingId: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  conflicts: AvailabilityConflict[];
  warnings: string[];
  blockers: string[];
  safeSummary: string;
};

export type AvailabilityScope = {
  bookingId?: string | null;
  propertySetupId?: string | null;
  propertyId?: string | null;
  /** When auditing a channel import row, exclude that imported booking from self-conflicts. */
  excludeChannelImportedBookingId?: string | null;
};

export type AvailabilityDateRange = { dateFrom?: string | null; dateTo?: string | null };

type CheckOptions = {
  checkType?: AvailabilityCheckType;
  persist?: boolean;
  dryRun?: boolean;
  accountId?: string | null;
};

type ChannelImportedBookingRow = {
  id: string;
  matched_booking_id?: string | null;
  checkin_date?: string | null;
  checkout_date?: string | null;
};

type ChannelCalendarSnapshotRow = {
  id: string;
  date?: string | null;
  availability_status?: string | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PROPERTY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
const SENSITIVE_KEY_RE = /(password|secret|token|credential|api[_-]?key|authorization|guest|phone|email|payment|access)/iu;
const CONFIRMATION_PURPOSES = new Set<BookingOpsCommunicationPurpose>([
  'request_deposit_payment', 'send_checkin_instructions', 'checkin_instructions',
  'remind_guest_before_checkin', 'arrival_confirmation_request', 'unit_ready_notice',
]);
const SAFE_PENDING_PURPOSES = new Set<BookingOpsCommunicationPurpose>([
  'neutral_booking_acknowledgement', 'neutral_status_update', 'request_missing_guest_data',
  'request_arrival_time', 'internal_status_notice', 'fallback_created_notice',
]);

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function safeMetadata(value?: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => !SENSITIVE_KEY_RE.test(key)));
}

export function normalizeAvailabilityDate(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const direct = /^\d{4}-\d{2}-\d{2}$/u.test(raw) ? raw : raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(direct)) return null;
  const parsed = new Date(`${direct}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== direct ? null : direct;
}

export function rangesOverlap(
  existingDateFrom: string,
  existingDateTo: string,
  requestedDateFrom: string,
  requestedDateTo: string,
): boolean {
  return existingDateFrom < requestedDateTo && requestedDateFrom < existingDateTo;
}

export function classifyAvailabilityConflicts(conflicts: AvailabilityConflict[]): AvailabilityConflictStatus {
  if (conflicts.some((item) => item.severity === 'confirmed')) return 'confirmed_conflict';
  if (conflicts.length > 0) return 'possible_conflict';
  return 'no_conflict';
}

function validateScope(scope: AvailabilityScope): AvailabilityScope {
  const bookingId = text(scope.bookingId) || null;
  const propertySetupId = text(scope.propertySetupId) || null;
  const propertyId = text(scope.propertyId) || null;
  const excludeChannelImportedBookingId = text(scope.excludeChannelImportedBookingId) || null;
  if (bookingId && !UUID_RE.test(bookingId)) throw new Error('Некорректный ID брони.');
  if (propertySetupId && !UUID_RE.test(propertySetupId)) throw new Error('Некорректный ID профиля объекта.');
  if (propertyId && !PROPERTY_RE.test(propertyId)) throw new Error('Некорректный ID объекта.');
  if (excludeChannelImportedBookingId && !UUID_RE.test(excludeChannelImportedBookingId)) {
    throw new Error('Некорректный ID импортированной брони.');
  }
  return { bookingId, propertySetupId, propertyId, excludeChannelImportedBookingId };
}

function addUtcDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/** True when a calendar night falls inside a half-open imported booking stay. */
export function isChannelCalendarDateCoveredByImportedBooking(
  date: string,
  bookings: Array<Pick<ChannelImportedBookingRow, 'checkin_date' | 'checkout_date'>>,
): boolean {
  const night = normalizeAvailabilityDate(date);
  if (!night) return false;
  return bookings.some((booking) => {
    const from = normalizeAvailabilityDate(booking.checkin_date);
    const to = normalizeAvailabilityDate(booking.checkout_date);
    return Boolean(from && to && night >= from && night < to);
  });
}

/**
 * Collapse contiguous calendar nights into one conflict per interval.
 * Conflict id is the first snapshot row id in the run.
 */
export function collapseChannelCalendarConflicts(
  rows: Array<Pick<ChannelCalendarSnapshotRow, 'id' | 'date'>>,
): AvailabilityConflict[] {
  const normalized = rows
    .map((row) => ({ id: String(row.id), date: normalizeAvailabilityDate(row.date) }))
    .filter((row): row is { id: string; date: string } => Boolean(row.date))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!normalized.length) return [];

  const conflicts: AvailabilityConflict[] = [];
  let runStart = normalized[0]!;
  let prevDate = normalized[0]!.date;
  const flush = () => {
    conflicts.push({ type: 'channel_calendar', id: runStart.id, severity: 'confirmed' });
  };
  for (let index = 1; index < normalized.length; index += 1) {
    const row = normalized[index]!;
    if (row.date !== addUtcDays(prevDate, 1)) {
      flush();
      runStart = row;
    }
    prevDate = row.date;
  }
  flush();
  return conflicts;
}

export type SyntheticReservationStay = {
  id: string;
  accountId: string;
  propertyId: string;
  dateFrom: string;
  dateTo: string;
};

export type SyntheticCalendarNight = {
  id: string;
  accountId: string;
  propertyId: string;
  date: string;
};

function orderedStay(dateFrom: unknown, dateTo: unknown): { dateFrom: string; dateTo: string } | null {
  const from = normalizeAvailabilityDate(dateFrom);
  const to = normalizeAvailabilityDate(dateTo);
  if (!from || !to || from === to) return null;
  return from < to ? { dateFrom: from, dateTo: to } : { dateFrom: to, dateTo: from };
}

/**
 * In-memory guard for synthetic stays and calendar nights.
 * Overlap uses the half-open `rangesOverlap` rule. Calendar nights are collapsed
 * with `collapseChannelCalendarConflicts`. Other accounts and other properties are ignored.
 * This does not create holds or call a channel manager.
 */
export function evaluateSyntheticAvailabilityConflicts(input: {
  accountId: string;
  propertyId: string;
  dateFrom: string;
  dateTo: string;
  reservations: readonly SyntheticReservationStay[];
  calendarNights?: readonly SyntheticCalendarNight[];
}): { status: AvailabilityConflictStatus; conflicts: AvailabilityConflict[] } {
  const accountId = text(input.accountId);
  const propertyId = text(input.propertyId);
  const requested = orderedStay(input.dateFrom, input.dateTo);
  if (!accountId || !propertyId || !requested) {
    return { status: 'missing_data', conflicts: [] };
  }

  const stayConflicts: AvailabilityConflict[] = [];
  for (const reservation of input.reservations) {
    if (text(reservation.accountId) !== accountId) continue;
    if (text(reservation.propertyId) !== propertyId) continue;
    const stay = orderedStay(reservation.dateFrom, reservation.dateTo);
    if (!stay) continue;
    if (!rangesOverlap(stay.dateFrom, stay.dateTo, requested.dateFrom, requested.dateTo)) continue;
    const id = text(reservation.id);
    if (!id) continue;
    stayConflicts.push({ type: 'booking', id, severity: 'confirmed' });
  }
  stayConflicts.sort((a, b) => a.id.localeCompare(b.id));

  const nights = (input.calendarNights ?? [])
    .filter((night) => text(night.accountId) === accountId && text(night.propertyId) === propertyId)
    .filter((night) => {
      const date = normalizeAvailabilityDate(night.date);
      return Boolean(date && date >= requested.dateFrom && date < requested.dateTo);
    })
    .map((night) => ({ id: text(night.id), date: night.date }));
  const conflicts = [...stayConflicts, ...collapseChannelCalendarConflicts(nights)];
  return { status: classifyAvailabilityConflicts(conflicts), conflicts };
}

function collectChannelCalendarConflicts(
  calendar: ChannelCalendarSnapshotRow[] | null | undefined,
  imported: ChannelImportedBookingRow[] | null | undefined,
): AvailabilityConflict[] {
  const unmatchedBooked: Array<{ id: string; date: string }> = [];
  const blockedDays: Array<{ id: string; date: string }> = [];
  for (const row of calendar ?? []) {
    const date = normalizeAvailabilityDate(row.date);
    if (!date) continue;
    const status = text(row.availability_status);
    if (status === 'blocked') {
      blockedDays.push({ id: String(row.id), date });
      continue;
    }
    if (status !== 'booked') continue;
    // Booked nights already explained by an overlapping imported booking (including the
    // booking under audit) must not become separate channel_calendar self-conflicts.
    if (isChannelCalendarDateCoveredByImportedBooking(date, imported ?? [])) continue;
    unmatchedBooked.push({ id: String(row.id), date });
  }
  return [
    ...collapseChannelCalendarConflicts(unmatchedBooked),
    ...collapseChannelCalendarConflicts(blockedDays),
  ];
}

function validateRange(range: AvailabilityDateRange): { dateFrom: string; dateTo: string } {
  const dateFrom = normalizeAvailabilityDate(range.dateFrom);
  const dateTo = normalizeAvailabilityDate(range.dateTo);
  if (!dateFrom || !dateTo) throw new Error('Укажите даты заезда и выезда.');
  if (dateFrom >= dateTo) throw new Error('Дата заезда должна быть раньше даты выезда.');
  return { dateFrom, dateTo };
}

async function resolveScopeAndRange(
  scopeInput: AvailabilityScope,
  rangeInput: AvailabilityDateRange = {},
  expectedAccountId?: string | null,
): Promise<Required<AvailabilityScope> & { dateFrom: string | null; dateTo: string | null }> {
  const scope = validateScope(scopeInput);
  const accountId = text(expectedAccountId) || null;
  let propertyId = scope.propertyId;
  let propertySetupId = scope.propertySetupId;
  let dateFrom = normalizeAvailabilityDate(rangeInput.dateFrom);
  let dateTo = normalizeAvailabilityDate(rangeInput.dateTo);

  if (scope.bookingId) {
    let bookingQuery = supabase.from('booking_ops_records')
      .select('id,property_id,check_in_at,check_out_at')
      .eq('id', scope.bookingId);
    if (accountId) bookingQuery = bookingQuery.eq('account_id', accountId);
    const { data, error } = await bookingQuery.maybeSingle();
    if (error) throw new Error(error.message);
    if (accountId && !data) throw new Error('booking_scope_mismatch');
    const bookingPropertyId = text(data?.property_id) || null;
    if (propertyId && bookingPropertyId && propertyId !== bookingPropertyId) {
      throw new Error('property_scope_mismatch');
    }
    propertyId ??= bookingPropertyId;
    dateFrom ??= normalizeAvailabilityDate(data?.check_in_at);
    dateTo ??= normalizeAvailabilityDate(data?.check_out_at);
  }

  if (propertySetupId) {
    const { data, error } = await supabase.from('booking_property_setup_profiles')
      .select('property_id').eq('id', propertySetupId).maybeSingle();
    if (error) throw new Error(error.message);
    const setupPropertyId = text(data?.property_id) || null;
    if (accountId && !setupPropertyId) throw new Error('property_scope_mismatch');
    if (propertyId && setupPropertyId && propertyId !== setupPropertyId) {
      throw new Error('property_scope_mismatch');
    }
    propertyId ??= setupPropertyId;
  }

  if (accountId && propertyId) {
    const ownership = await supabase.from('properties')
      .select('id')
      .eq('id', propertyId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (ownership.error) throw new Error(ownership.error.message);
    if (!ownership.data) throw new Error('property_scope_mismatch');
  }

  if (propertyId && !propertySetupId) {
    const { data } = await supabase.from('booking_property_setup_profiles')
      .select('id').eq('property_id', propertyId).order('updated_at', { ascending: false }).limit(1).maybeSingle();
    propertySetupId = text(data?.id) || null;
  }

  return {
    bookingId: scope.bookingId ?? null,
    propertySetupId: propertySetupId ?? null,
    propertyId: propertyId ?? null,
    excludeChannelImportedBookingId: scope.excludeChannelImportedBookingId ?? null,
    dateFrom,
    dateTo,
  };
}

function scopeOr(propertySetupId: string | null, propertyId: string | null): string {
  return [
    propertySetupId ? `property_setup_id.eq.${propertySetupId}` : '',
    propertyId ? `property_id.eq.${propertyId}` : '',
  ].filter(Boolean).join(',');
}

async function persistCheck(
  result: AvailabilityCheckResult,
  checkType: AvailabilityCheckType,
  accountId?: string | null,
): Promise<string | null> {
  const canonicalAccountId = text(accountId);
  const canonicalBookingId = text(result.bookingId);
  const canonicalPropertyId = text(result.propertyId);
  if (canonicalAccountId && canonicalAccountId !== 'legacy' && canonicalBookingId && canonicalPropertyId) {
    const scopeCheck = await supabase.from('booking_ops_records')
      .select('id')
      .eq('id', canonicalBookingId)
      .eq('account_id', canonicalAccountId)
      .eq('property_id', canonicalPropertyId)
      .maybeSingle();
    if (scopeCheck.error) throw new Error(scopeCheck.error.message);
    if (!scopeCheck.data) throw new Error('booking_scope_mismatch');
  }
  const { data, error } = await supabase.from('booking_overbooking_conflict_checks').insert({
    id: randomUUID(), account_id: text(accountId) || null,
    property_setup_id: result.propertySetupId, property_id: result.propertyId,
    booking_id: result.bookingId, check_type: checkType, status: result.status,
    requested_date_from: result.dateFrom, requested_date_to: result.dateTo,
    conflicts: result.conflicts, warnings: result.warnings, blockers: result.blockers,
    safe_summary: result.safeSummary,
  }).select('id').single();
  if (error) return null;
  return text(data?.id) || null;
}

async function updateBookingRisk(
  result: AvailabilityCheckResult,
  accountId?: string | null,
): Promise<void> {
  if (!result.bookingId) return;
  const availabilityStatus = result.status === 'no_conflict' ? 'held'
    : result.status === 'missing_data' ? 'missing_data'
      : result.status === 'failed' ? 'blocked' : 'conflict';
  let query = supabase.from('booking_ops_records').update({
    availability_status: availabilityStatus,
    overbooking_risk_status: result.status,
    availability_summary: { status: result.status, check_id: result.id, blockers: result.blockers },
    updated_at: new Date().toISOString(),
  }).eq('id', result.bookingId);
  const canonicalAccountId = text(accountId);
  if (canonicalAccountId) {
    query = query.eq('account_id', canonicalAccountId);
    const canonicalPropertyId = text(result.propertyId);
    if (canonicalPropertyId) query = query.eq('property_id', canonicalPropertyId);
    const { data, error } = await query.select('id').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error('booking_scope_mismatch');
    return;
  }
  await query;
}

async function persistAvailabilityResult(result:AvailabilityCheckResult,options:CheckOptions){
  const fence=currentChannelImportWriteFence();
  if(!fence){
    result.id=await persistCheck(result,options.checkType??'manual_review',options.accountId);
    await updateBookingRisk(result,options.accountId);return;
  }
  if(text(options.accountId)!==fence.scope.accountId)throw Error('channel_import_check_scope_mismatch');
  const id=randomUUID();
  const values={id,account_id:fence.scope.accountId,property_setup_id:result.propertySetupId,property_id:result.propertyId,
    booking_id:result.bookingId,check_type:options.checkType??'manual_review',status:result.status,
    requested_date_from:result.dateFrom,requested_date_to:result.dateTo,conflicts:result.conflicts,warnings:result.warnings,
    blockers:result.blockers,safe_summary:result.safeSummary};
  const {data,error}=await supabase.rpc('booking_cm_persist_availability_check_fenced_v1',{p_scope:fence.scope,p_run_id:fence.runId,p_values:values});
  if(error||data!==id)throw Error('channel_import_availability_audit_failed');
  result.id=id;
}

function toAvailabilityResultBase(
  resolved: Awaited<ReturnType<typeof resolveScopeAndRange>>,
): Pick<AvailabilityCheckResult, 'propertySetupId' | 'propertyId' | 'bookingId' | 'dateFrom' | 'dateTo'> {
  return {
    propertySetupId: resolved.propertySetupId,
    propertyId: resolved.propertyId,
    bookingId: resolved.bookingId,
    dateFrom: resolved.dateFrom,
    dateTo: resolved.dateTo,
  };
}

export async function checkAvailabilityConflict(
  input: AvailabilityScope & AvailabilityDateRange,
  options: CheckOptions = {},
): Promise<AvailabilityCheckResult> {
  let resolved: Awaited<ReturnType<typeof resolveScopeAndRange>>;
  try {
    resolved = await resolveScopeAndRange(input, input, options.accountId);
  } catch (error) {
    return {
      id: null, status: 'failed', propertySetupId: text(input.propertySetupId) || null,
      propertyId: text(input.propertyId) || null, bookingId: text(input.bookingId) || null,
      dateFrom: normalizeAvailabilityDate(input.dateFrom), dateTo: normalizeAvailabilityDate(input.dateTo),
      conflicts: [], warnings: [], blockers: ['Не удалось проверить доступность.'],
      safeSummary: error instanceof Error ? error.message : 'Не удалось проверить доступность.',
    };
  }
  const scopeBase = toAvailabilityResultBase(resolved);
  const missing = [!resolved.propertyId && !resolved.propertySetupId ? 'Не указан объект.' : '',
    !resolved.dateFrom || !resolved.dateTo ? 'Не указаны даты проживания.' : ''].filter(Boolean);
  if (missing.length) {
    const result: AvailabilityCheckResult = {
      id: null, status: 'missing_data', ...scopeBase, conflicts: [], warnings: [], blockers: missing,
      safeSummary: 'Недостаточно данных для проверки доступности.',
    };
    if (options.persist !== false) {
      await persistAvailabilityResult(result,options);
    }
    return result;
  }
  if (resolved.dateFrom! >= resolved.dateTo!) {
    const result: AvailabilityCheckResult = {
      id: null, status: 'failed', ...scopeBase, conflicts: [], warnings: [],
      blockers: ['Дата заезда должна быть раньше даты выезда.'], safeSummary: 'Некорректный диапазон дат.',
    };
    if (options.persist !== false) {
      await persistAvailabilityResult(result,options);
    }
    return result;
  }
  if (options.dryRun) {
    return { id: null, status: 'dry_run', ...scopeBase, conflicts: [], warnings: [], blockers: [], safeSummary: 'Проверка запланирована.' };
  }

  const conflicts: AvailabilityConflict[] = [];
  const errors: string[] = [];
  const orFilter = scopeOr(resolved.propertySetupId, resolved.propertyId);
  const canonicalAccountId = text(options.accountId);

  let holdsQuery = supabase.from('booking_availability_holds')
    .select('id,booking_id,status,hold_expires_at')
    .or(orFilter).in('status', ['active', 'confirmed'])
    .lt('date_from', resolved.dateTo!).gt('date_to', resolved.dateFrom!);
  let blocksQuery = supabase.from('booking_availability_blocks')
    .select('id,status').or(orFilter).in('status', ['active', 'blocked'])
    .lt('date_from', resolved.dateTo!).gt('date_to', resolved.dateFrom!);
  let bookingsQuery = resolved.propertyId
    ? supabase.from('booking_ops_records').select('id').eq('property_id', resolved.propertyId)
      .lt('check_in_at', `${resolved.dateTo}T00:00:00.000Z`)
      .gt('check_out_at', `${resolved.dateFrom}T00:00:00.000Z`)
    : null;

  if (canonicalAccountId) {
    holdsQuery = holdsQuery.eq('account_id', canonicalAccountId);
    blocksQuery = blocksQuery.eq('account_id', canonicalAccountId);
    if (bookingsQuery) bookingsQuery = bookingsQuery.eq('account_id', canonicalAccountId);
  }

  const [holdsResult, blocksResult, bookingsResult] = await Promise.all([
    holdsQuery,
    blocksQuery,
    bookingsQuery ?? Promise.resolve({ data: [], error: null }),
  ]);
  if (holdsResult.error || blocksResult.error || bookingsResult.error) errors.push('Основной календарь временно недоступен.');
  const now = Date.now();
  for (const row of holdsResult.data ?? []) {
    if (resolved.bookingId && row.booking_id === resolved.bookingId) continue;
    if (row.hold_expires_at && new Date(row.hold_expires_at).getTime() <= now) continue;
    conflicts.push({ type: 'active_hold', id: String(row.id), severity: 'possible' });
  }
  for (const row of blocksResult.data ?? []) conflicts.push({ type: 'manual_block', id: String(row.id), severity: 'confirmed' });
  for (const row of bookingsResult.data ?? []) {
    if (resolved.bookingId && row.id === resolved.bookingId) continue;
    conflicts.push({ type: 'booking', id: String(row.id), severity: 'confirmed' });
  }

  if (resolved.propertyId || resolved.propertySetupId) {
    let objectsQuery = supabase.from('booking_channel_imported_objects')
      .select('connection_id,external_object_id,matched_property_id,matched_property_setup_id');
    objectsQuery = resolved.propertySetupId
      ? objectsQuery.eq('matched_property_setup_id', resolved.propertySetupId)
      : objectsQuery.eq('matched_property_id', resolved.propertyId!);
    const { data: objects, error: objectsError } = await objectsQuery;
    if (objectsError) errors.push('Снимок менеджера каналов временно недоступен.');
    for (const object of objects ?? []) {
      const [{ data: imported, error: importedError }, { data: calendar, error: calendarError }] = await Promise.all([
        supabase.from('booking_channel_imported_bookings').select('id,matched_booking_id,checkin_date,checkout_date')
          .eq('connection_id', object.connection_id).eq('external_object_id', object.external_object_id)
          .neq('status', 'cancelled').lt('checkin_date', resolved.dateTo!).gt('checkout_date', resolved.dateFrom!),
        supabase.from('booking_channel_calendar_snapshots').select('id,date,availability_status').eq('connection_id', object.connection_id)
          .eq('external_object_id', object.external_object_id).in('availability_status', ['booked', 'blocked'])
          .gte('date', resolved.dateFrom!).lt('date', resolved.dateTo!),
      ]);
      if (importedError || calendarError) errors.push('Часть импортированного календаря не проверена.');
      for (const row of (imported ?? []) as ChannelImportedBookingRow[]) {
        if (resolved.bookingId && row.matched_booking_id === resolved.bookingId) continue;
        if (
          resolved.excludeChannelImportedBookingId
          && String(row.id) === resolved.excludeChannelImportedBookingId
        ) continue;
        conflicts.push({ type: 'channel_booking', id: String(row.id), severity: 'confirmed' });
      }
      conflicts.push(
        ...collectChannelCalendarConflicts(
          calendar as ChannelCalendarSnapshotRow[] | null,
          imported as ChannelImportedBookingRow[] | null,
        ),
      );
    }
  }

  const status = errors.length > 0 ? 'failed' : classifyAvailabilityConflicts(conflicts);
  const result: AvailabilityCheckResult = {
    id: null, status, ...scopeBase, conflicts, warnings: errors,
    blockers: status === 'no_conflict' ? [] : [status === 'failed'
      ? 'Не удалось подтвердить доступность.' : 'Найдено пересечение дат. Нужна проверка оператора.'],
    safeSummary: status === 'no_conflict' ? 'Пересечений не найдено.'
      : status === 'failed' ? 'Проверка доступности не завершена.' : `Найдено пересечений: ${conflicts.length}.`,
  };
  if (options.persist !== false) {
    await persistAvailabilityResult(result,options);
  }
  return result;
}

export async function createAvailabilityHold(
  input: AvailabilityScope & AvailabilityDateRange & { source: AvailabilityHoldSource; holdMinutes?: number; safeSummary?: string },
  options?: { metadata?: Record<string, unknown>; accountId?: string | null },
): Promise<Record<string, unknown>> {
  const canonicalAccountId = text(options?.accountId);
  const resolved = await resolveScopeAndRange(input, input, canonicalAccountId || null);
  if (!resolved.propertyId && !resolved.propertySetupId) throw new Error('Укажите объект.');
  const range = validateRange(resolved);
  const holdMinutes = Math.min(7 * 24 * 60, Math.max(5, Math.round(input.holdMinutes ?? 30)));
  const expiresAt = new Date(Date.now() + holdMinutes * 60_000).toISOString();
  const key = createHash('sha256').update([
    canonicalAccountId || '-', resolved.bookingId ?? '-', resolved.propertySetupId ?? '-',
    resolved.propertyId ?? '-', range.dateFrom, range.dateTo, input.source,
  ].join('|')).digest('hex');
  const commonArgs = {
    p_property_setup_id: resolved.propertySetupId, p_property_id: resolved.propertyId,
    p_booking_id: resolved.bookingId, p_source: input.source, p_date_from: range.dateFrom,
    p_date_to: range.dateTo, p_hold_expires_at: expiresAt,
    p_safe_summary: text(input.safeSummary) || 'Временная бронь дат.',
    p_metadata: safeMetadata(options?.metadata), p_idempotency_key: key,
  };
  const fence=currentChannelImportWriteFence();
  if(fence&&(fence.scope.accountId!==canonicalAccountId||fence.scope.propertyId!==resolved.propertyId))throw Error('channel_import_hold_scope_mismatch');
  const { data, error } = fence ? await supabase.rpc('booking_cm_create_hold_fenced_v1',{p_scope:fence.scope,p_run_id:fence.runId,...commonArgs}) : canonicalAccountId
    ? await supabase.rpc('create_booking_availability_hold_atomic_account_v1', {
      p_account_id: canonicalAccountId,
      ...commonArgs,
    })
    : await supabase.rpc('create_booking_availability_hold_atomic', commonArgs);
  if (error) throw new Error(error.message);
  return (data ?? {}) as Record<string, unknown>;
}

export async function releaseAvailabilityHold(
  holdId: string,
  metadata?: Record<string, unknown>,
  accountId?: string | null,
  expectedScope?: Pick<AvailabilityScope, 'propertyId' | 'propertySetupId'>,
) {
  if (!UUID_RE.test(text(holdId))) throw new Error('Некорректный ID удержания.');
  let query = supabase.from('booking_availability_holds').update({
    status: 'released', metadata: safeMetadata(metadata), updated_at: new Date().toISOString(),
  }).eq('id', holdId).in('status', ['active', 'blocked']);
  const canonicalAccountId = text(accountId);
  if (canonicalAccountId) query = query.eq('account_id', canonicalAccountId);
  const expectedOr = scopeOr(
    text(expectedScope?.propertySetupId) || null,
    text(expectedScope?.propertyId) || null,
  );
  if (expectedOr) query = query.or(expectedOr);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (canonicalAccountId && !data) throw new Error('availability_scope_mismatch');
  return data;
}

export async function confirmAvailabilityHold(
  holdId: string,
  bookingId?: string,
  metadata?: Record<string, unknown>,
  accountId?: string | null,
  expectedScope?: Pick<AvailabilityScope, 'propertyId' | 'propertySetupId'>,
) {
  if (!UUID_RE.test(text(holdId)) || (bookingId && !UUID_RE.test(text(bookingId)))) throw new Error('Некорректный ID.');
  const canonicalAccountId = text(accountId);
  const expectedPropertyId = text(expectedScope?.propertyId);
  if (canonicalAccountId && bookingId) {
    let bookingQuery = supabase.from('booking_ops_records').select('id')
      .eq('id', bookingId).eq('account_id', canonicalAccountId);
    if (expectedPropertyId) bookingQuery = bookingQuery.eq('property_id', expectedPropertyId);
    const booking = await bookingQuery.maybeSingle();
    if (booking.error) throw new Error(booking.error.message);
    if (!booking.data) throw new Error('booking_scope_mismatch');
  }
  const patch: Record<string, unknown> = {
    status: 'confirmed', hold_expires_at: null, metadata: safeMetadata(metadata),
    updated_at: new Date().toISOString(),
  };
  if (bookingId) patch.booking_id = bookingId;
  let query = supabase.from('booking_availability_holds').update(patch)
    .eq('id', holdId).eq('conflict_status', 'no_conflict');
  if (canonicalAccountId) query = query.eq('account_id', canonicalAccountId);
  const expectedOr = scopeOr(
    text(expectedScope?.propertySetupId) || null,
    text(expectedScope?.propertyId) || null,
  );
  if (expectedOr) query = query.or(expectedOr);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) {
    if (canonicalAccountId) throw new Error('availability_scope_mismatch');
    throw new Error('Удержание нельзя подтвердить без успешной проверки.');
  }
  return data;
}

export async function expireAvailabilityHolds(options?: {
  propertyId?: string;
  before?: string;
  accountId?: string | null;
}) {
  let query = supabase.from('booking_availability_holds')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('status', 'active').lte('hold_expires_at', options?.before ?? new Date().toISOString());
  if (options?.propertyId) {
    query = query.eq('property_id', validateScope({ propertyId: options.propertyId }).propertyId!);
  }
  const canonicalAccountId = text(options?.accountId);
  if (canonicalAccountId) query = query.eq('account_id', canonicalAccountId);
  const { data, error } = await query.select('id');
  if (error) throw new Error(error.message);
  return { expired: data?.length ?? 0 };
}

export async function createAvailabilityBlock(
  input: AvailabilityScope & AvailabilityDateRange & { source?: 'operator' | 'maintenance' | 'owner_stay' | 'channel_import' | 'internal'; reason?: string },
  metadata?: Record<string, unknown>,
  accountId?: string | null,
) {
  const canonicalAccountId = text(accountId);
  const resolved = await resolveScopeAndRange(input, input, canonicalAccountId || null);
  if (!resolved.propertyId && !resolved.propertySetupId) throw new Error('Укажите объект.');
  const range = validateRange(resolved);
  const { data, error } = await supabase.from('booking_availability_blocks').insert({
    id: randomUUID(), account_id: canonicalAccountId || null,
    property_setup_id: resolved.propertySetupId, property_id: resolved.propertyId,
    source: input.source ?? 'operator', status: 'active', date_from: range.dateFrom, date_to: range.dateTo,
    reason: text(input.reason).slice(0, 500) || null, safe_summary: 'Даты закрыты оператором.',
    metadata: safeMetadata(metadata),
  }).select('*').single();
  if (error) throw new Error(error.message);
  return data;
}

export async function releaseAvailabilityBlock(
  blockId: string,
  metadata?: Record<string, unknown>,
  accountId?: string | null,
  expectedScope?: Pick<AvailabilityScope, 'propertyId' | 'propertySetupId'>,
) {
  if (!UUID_RE.test(text(blockId))) throw new Error('Некорректный ID блокировки.');
  let query = supabase.from('booking_availability_blocks').update({
    status: 'released', metadata: safeMetadata(metadata), updated_at: new Date().toISOString(),
  }).eq('id', blockId);
  const canonicalAccountId = text(accountId);
  if (canonicalAccountId) query = query.eq('account_id', canonicalAccountId);
  const expectedOr = scopeOr(
    text(expectedScope?.propertySetupId) || null,
    text(expectedScope?.propertyId) || null,
  );
  if (expectedOr) query = query.or(expectedOr);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (canonicalAccountId && !data) throw new Error('availability_scope_mismatch');
  return data;
}

export async function checkBookingOverbookingRisk(bookingId: string, options?: CheckOptions) {
  return checkAvailabilityConflict({ bookingId }, { ...options, checkType: options?.checkType ?? 'pre_confirmation' });
}

export async function checkPropertyDateRange(
  property: { propertySetupId?: string; propertyId?: string }, dateFrom: string, dateTo: string, options?: CheckOptions,
) {
  return checkAvailabilityConflict({ ...property, dateFrom, dateTo }, options);
}

export async function getAvailabilityStatus(
  scopeInput: AvailabilityScope,
  dateRange: AvailabilityDateRange = {},
  options?: { accountId?: string | null },
) {
  const canonicalAccountId = text(options?.accountId);
  const resolved = await resolveScopeAndRange(scopeInput, dateRange, canonicalAccountId || null);
  const orFilter = scopeOr(resolved.propertySetupId, resolved.propertyId);
  if (!orFilter) return {
    status: 'missing_data', activeHolds: [], activeBlocks: [], conflicts: [], lastCheck: null,
    blockers: ['Не указан объект.'], nextAction: 'Укажите объект и даты проживания.', range: resolved,
  };
  const now = new Date().toISOString();
  let holdsQuery = supabase.from('booking_availability_holds').select('*').or(orFilter)
    .in('status', ['active', 'confirmed'])
    .or(`hold_expires_at.is.null,hold_expires_at.gt.${now}`).order('date_from');
  let blocksQuery = supabase.from('booking_availability_blocks').select('*').or(orFilter)
    .in('status', ['active', 'blocked']).order('date_from');
  let checksQuery = supabase.from('booking_overbooking_conflict_checks').select('*').or(orFilter)
    .order('created_at', { ascending: false }).limit(50);
  if (canonicalAccountId) {
    holdsQuery = holdsQuery.eq('account_id', canonicalAccountId);
    blocksQuery = blocksQuery.eq('account_id', canonicalAccountId);
    checksQuery = checksQuery.eq('account_id', canonicalAccountId);
  }
  const [holds, blocks, checks] = await Promise.all([holdsQuery, blocksQuery, checksQuery]);
  if (holds.error || blocks.error || checks.error) throw new Error(holds.error?.message ?? blocks.error?.message ?? checks.error?.message);
  const conflictRows = (checks.data ?? []).filter((row) => ['possible_conflict', 'confirmed_conflict', 'failed', 'missing_data'].includes(row.status));
  const lastCheck = checks.data?.[0] ?? null;
  const blockers = lastCheck?.blockers && Array.isArray(lastCheck.blockers) ? lastCheck.blockers.map(String) : [];
  const horizonStart = new Date().toISOString().slice(0, 10);
  const horizonEnd = (days: number) => {
    const date = new Date(`${horizonStart}T00:00:00.000Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10);
  };
  const countRanges = (days: number) => [...(holds.data ?? []), ...(blocks.data ?? [])]
    .filter((row) => text(row.date_from) < horizonEnd(days) && horizonStart < text(row.date_to)).length;
  return {
    status: lastCheck?.status ?? 'unchecked', activeHolds: holds.data ?? [], activeBlocks: blocks.data ?? [],
    conflicts: conflictRows, lastCheck, blockers,
    nextAction: blockers[0] ?? (conflictRows.length ? 'Проверить пересечения и принять решение.' : 'Запустить проверку доступности.'),
    range: resolved, horizon: { next7Days: countRanges(7), next14Days: countRanges(14) },
  };
}

export async function getAvailabilityBlockers(
  scope: AvailabilityScope,
  options?: { accountId?: string | null },
) {
  return (await getAvailabilityStatus(scope, {}, options)).blockers;
}

export async function explainAvailabilityConflict(
  input: { checkId?: string; bookingId?: string },
  accountId?: string | null,
  expectedScope?: Pick<AvailabilityScope, 'propertyId'>,
) {
  let query = supabase.from('booking_overbooking_conflict_checks').select('*');
  if (input.checkId) query = query.eq('id', input.checkId);
  else if (input.bookingId) query = query.eq('booking_id', input.bookingId).order('created_at', { ascending: false }).limit(1);
  else throw new Error('Укажите ID проверки или брони.');
  const canonicalAccountId = text(accountId);
  if (canonicalAccountId) query = query.eq('account_id', canonicalAccountId);
  const expectedPropertyId = text(expectedScope?.propertyId);
  if (expectedPropertyId) query = query.eq('property_id', expectedPropertyId);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return {
    id: data.id, status: data.status, safeSummary: data.safe_summary,
    blockers: Array.isArray(data.blockers) ? data.blockers.map(String) : [],
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [], createdAt: data.created_at,
  };
}

export async function buildAvailabilitySummaryForBookingOps(bookingId: string) {
  const [risk, status] = await Promise.all([
    checkBookingOverbookingRisk(bookingId, { checkType: 'manual_review' }),
    getAvailabilityStatus({ bookingId }),
  ]);
  return { risk, status, nextAction: risk.blockers[0] ?? status.nextAction };
}

export async function shouldBlockBookingConfirmation(bookingId: string) {
  const check = await checkBookingOverbookingRisk(bookingId, { checkType: 'pre_confirmation' });
  return { block: check.status !== 'no_conflict', check };
}

type IntentLike = Pick<BookingOpsCommunicationIntent, 'purpose' | 'messageText'>
  & Partial<Pick<BookingOpsCommunicationIntent, 'bookingOpsRecordId' | 'bookingId'>>;

export function isConfirmationLikeCommunication(intent: Pick<IntentLike, 'purpose' | 'messageText'>): boolean {
  if (SAFE_PENDING_PURPOSES.has(intent.purpose)) return false;
  if (CONFIRMATION_PURPOSES.has(intent.purpose)) return true;
  return /(?:бронь|бронирован\w*|даты).{0,40}(?:подтвержден\w*|гарантирован\w*)|оплат(?:ите|а).{0,40}(?:подтвержден\w*|брон)/iu.test(intent.messageText);
}

export async function shouldBlockCommunicationIntent(
  intent: IntentLike,
  options: { accountId?: string | null } = {},
) {
  if (!isConfirmationLikeCommunication(intent)) {
    return { block: false, status: 'not_applicable' as const, summary: 'Нейтральное сообщение разрешено.' };
  }
  const bookingId = text(intent.bookingOpsRecordId) || text(intent.bookingId);
  if (!bookingId || !UUID_RE.test(bookingId)) {
    return { block: true, status: 'missing_data' as const, summary: 'Нет данных брони для подтверждения доступности.' };
  }
  const check = await checkAvailabilityConflict(
    { bookingId },
    { checkType: 'communication_guard', accountId: options.accountId },
  );
  return {
    block: check.status !== 'no_conflict', status: check.status,
    summary: check.status === 'no_conflict' ? 'Доступность подтверждена проверкой.' : 'Подтверждающее сообщение заблокировано до проверки доступности.',
    check,
  };
}

async function resolveChannelImportAvailabilityScope(connectionId: string): Promise<{
  accountId: string;
  propertyId: string;
  propertySetupId: string;
}> {
  const connection = await supabase.from('booking_channel_manager_connections')
    .select('id,property_setup_id')
    .eq('id', connectionId)
    .maybeSingle();
  if (connection.error) throw new Error(connection.error.message);
  const propertySetupId = text(connection.data?.property_setup_id);
  if (!propertySetupId) throw new Error('connection_scope_invalid');

  const setup = await supabase.from('booking_property_setup_profiles')
    .select('id,property_id')
    .eq('id', propertySetupId)
    .maybeSingle();
  if (setup.error) throw new Error(setup.error.message);
  const propertyId = text(setup.data?.property_id);
  if (!propertyId) throw new Error('connection_scope_invalid');

  const property = await supabase.from('properties')
    .select('id,account_id')
    .eq('id', propertyId)
    .maybeSingle();
  if (property.error) throw new Error(property.error.message);
  const accountId = text(property.data?.account_id);
  if (!accountId) throw new Error('connection_scope_invalid');

  return { accountId, propertyId, propertySetupId };
}

export async function auditChannelImportAvailability(connectionId: string, options: { persist?: boolean } = {}) {
  const canonicalConnectionId = text(connectionId);
  if (!UUID_RE.test(canonicalConnectionId)) throw new Error('Некорректный ID подключения.');
  const canonical = await resolveChannelImportAvailabilityScope(canonicalConnectionId);
  const { data, error } = await supabase.from('booking_channel_imported_bookings')
    .select('id,matched_booking_id,matched_property_setup_id,external_object_id,checkin_date,checkout_date,status')
    .eq('connection_id', canonicalConnectionId).neq('status', 'cancelled');
  if (error) throw new Error(error.message);
  const results: AvailabilityCheckResult[] = [];
  for (const row of data ?? []) {
    let propertySetupId = text(row.matched_property_setup_id) || null;
    let propertyId: string | null = null;
    if (row.external_object_id) {
      const { data: object, error: objectError } = await supabase.from('booking_channel_imported_objects')
        .select('matched_property_setup_id,matched_property_id').eq('connection_id', canonicalConnectionId)
        .eq('external_object_id', row.external_object_id).maybeSingle();
      if (objectError) throw new Error(objectError.message);
      const objectPropertySetupId = text(object?.matched_property_setup_id) || null;
      const objectPropertyId = text(object?.matched_property_id) || null;
      if (propertySetupId && objectPropertySetupId && propertySetupId !== objectPropertySetupId) {
        throw new Error('property_scope_mismatch');
      }
      propertySetupId ??= objectPropertySetupId;
      propertyId = objectPropertyId;
    }
    if (propertySetupId && propertySetupId !== canonical.propertySetupId) {
      throw new Error('property_scope_mismatch');
    }
    if (propertyId && propertyId !== canonical.propertyId) {
      throw new Error('property_scope_mismatch');
    }
    if (propertySetupId === canonical.propertySetupId && !propertyId) {
      propertyId = canonical.propertyId;
    }

    results.push(await checkAvailabilityConflict({
      bookingId: text(row.matched_booking_id) || null,
      excludeChannelImportedBookingId: text(row.id) || null,
      propertySetupId,
      propertyId,
      dateFrom: row.checkin_date,
      dateTo: row.checkout_date,
    }, { checkType: 'channel_import', accountId: canonical.accountId, persist: options.persist }));
  }
  return results;
}
