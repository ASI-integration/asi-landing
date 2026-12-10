import { createHash } from 'node:crypto';
import { supabase } from '@/lib/supabase';

export const GUEST_MEMORY_MAX_PREFERENCES = 12;
export const GUEST_MEMORY_MAX_EVENTS = 50;
export const GUEST_MEMORY_CONTEXT_MAX_EVENTS = 3;
export const GUEST_MEMORY_RETENTION_MONTHS = 24;

/** Calendar-month horizon in UTC; clamp month-end/leap-day boundaries. */
export function guestMemoryCutoff(now: Date = new Date()): Date {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid_memory_clock');
  const cutoff = new Date(now.getTime());
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - GUEST_MEMORY_RETENTION_MONTHS);
  const end = new Date(cutoff.getTime());
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  cutoff.setUTCDate(Math.min(day, end.getUTCDate()));
  return cutoff;
}

export function isGuestMemoryFresh(value: unknown, now: Date = new Date()): boolean {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms >= guestMemoryCutoff(now).getTime() && ms <= now.getTime();
}

export type CorporateGuestProfile = {
  companyId: string;
  companyName: string;
  source: 'verified_booking' | 'operator_confirmed';
  sourceRef: string;
  verifiedAt: string;
};

export type GuestMemoryLanguage = 'ru' | 'en';
export type GuestCommunicationMode = 'text' | 'voice';
export type GuestPreferenceKey =
  | 'quiet_room'
  | 'parking'
  | 'late_checkout'
  | 'accessibility'
  | 'crib'
  | 'pet';
export type GuestMemoryEventType =
  | 'completed_stay'
  | 'booking_verified'
  | 'maintenance_resolution'
  | 'operator_confirmed_resolution'
  | 'refund_outcome'
  | 'access_incident'
  | 'house_rule_violation'
  | 'late_checkout_history';
export type GuestMemorySource =
  | 'explicit_guest'
  | 'verified_booking'
  | 'operator_confirmed'
  | 'deterministic_system';

export type GuestMemoryProfile = {
  guestId: string;
  preferredLanguage: GuestMemoryLanguage | null;
  preferredCommunicationMode: GuestCommunicationMode | null;
  stayCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastStayAt: string | null;
  corporateProfile?: CorporateGuestProfile;
};

export type GuestMemoryPreference = {
  id: string;
  key: GuestPreferenceKey;
  value: string;
  source: GuestMemorySource;
  sourceRef: string | null;
  confidence: number;
  createdAt: string;
  updatedAt: string;
};

export type GuestMemoryEvent = {
  id: string;
  type: GuestMemoryEventType;
  summary: string;
  bookingReference: string | null;
  source: Exclude<GuestMemorySource, 'explicit_guest'>;
  sourceRef: string | null;
  confidence: number;
  occurredAt: string;
  createdAt: string;
  historyOnly: boolean;
};

export type GuestLongTermMemory = {
  profile: GuestMemoryProfile | null;
  preferences: GuestMemoryPreference[];
  events: GuestMemoryEvent[];
};

export type RelevantGuestMemoryContext = {
  corporateProfile?: CorporateGuestProfile;
  preferredLanguage: GuestMemoryLanguage | null;
  preferredCommunicationMode: GuestCommunicationMode | null;
  returningGuest: boolean;
  stayCount: number;
  lastStayAt: string | null;
  preferences: GuestMemoryPreference[];
  events: GuestMemoryEvent[];
};

export type GuestMemoryInboundObservation = {
  observed: boolean;
  preferenceOnly: boolean;
  sensitiveRejected: boolean;
};

export type GuestMemoryScope = {
  accountId: string;
  guestId: string;
};

type SupabaseLike = { from: (table: string) => any };

const PREFERENCE_KEYS = new Set<GuestPreferenceKey>([
  'quiet_room',
  'parking',
  'late_checkout',
  'accessibility',
  'crib',
  'pet',
]);
const EVENT_TYPES = new Set<GuestMemoryEventType>([
  'completed_stay',
  'booking_verified',
  'maintenance_resolution',
  'operator_confirmed_resolution',
  'refund_outcome',
  'access_incident',
  'house_rule_violation',
  'late_checkout_history',
]);
const SOURCES = new Set<GuestMemorySource>([
  'explicit_guest',
  'verified_booking',
  'operator_confirmed',
  'deterministic_system',
]);

function boundedText(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function exactIdentifier(value: unknown, max: number, field: string): string {
  if (typeof value !== 'string' || !value || value.length > max || value.trim() !== value || /\s/u.test(value)) {
    throw new Error(field + '_invalid');
  }
  return value;
}

function safeAccountId(value: unknown): string {
  return exactIdentifier(value, 120, 'account_id');
}

function safeGuestId(value: unknown): string {
  return exactIdentifier(value, 120, 'guest_id');
}

type MemoryBindingEvidence = { channel: string; authenticatedExternalRef: string };

// A server-asserted account alone is not authorization. Either canonical property/
// reservation ownership or a fresh independently verified channel binding is required.
export async function resolveGuestMemoryAccountId(input: {
  accountId?: string | null;
  propertyId?: string | null;
  reservationId?: string | null;
  reservationSource?: 'telegram';
  guestId?: string | null;
  binding?: MemoryBindingEvidence;
  db?: SupabaseLike;
}): Promise<string | null> {
  // accountId is a trusted server assertion, never a substitute for checking
  // any supplied canonical property/reservation evidence.
  const explicit = input.accountId == null ? '' : input.accountId;
  if (explicit && (typeof explicit !== 'string' || explicit.length > 120 || explicit.trim() !== explicit || /\s/u.test(explicit))) return null;
  const owners: string[] = [];
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  try {
    if (input.propertyId) {
      const row = await maybeOne(db.from('properties').select('account_id').eq('id', input.propertyId));
      const accountId = safeAccountId(row?.account_id);
      owners.push(accountId);
    }
    if (input.reservationId) {
      // Telegram's reservation id is not Booking Ops' generated record id.
      // Only a typed source with matching guest, property and account may use booking_id.
      if (input.reservationSource === 'telegram') {
        const guestId = safeGuestId(input.guestId);
        if (!input.propertyId || !explicit || owners[0] !== explicit) return null;
        const source = await maybeOne(db.from('tg_guest_reservations')
          .select('id,property_id,guest_id').eq('id', input.reservationId));
        if (!source || String(source.id) !== input.reservationId
          || String(source.property_id) !== input.propertyId || String(source.guest_id) !== guestId) return null;
        const row = await maybeOne(db.from('booking_ops_records')
          .select('id,booking_id,account_id,property_id').eq('booking_id', input.reservationId)
          .eq('account_id', explicit).eq('property_id', input.propertyId));
        if (!row || !row.id || String(row.booking_id) !== input.reservationId
          || row.account_id !== explicit || row.property_id !== input.propertyId) return null;
        owners.push(safeAccountId(row.account_id));
      } else {
        const row = await maybeOne(db.from('booking_ops_records').select('account_id,property_id').eq('id', input.reservationId));
        const accountId = safeAccountId(row?.account_id);
        if (input.propertyId && row?.property_id !== input.propertyId) return null;
        owners.push(accountId);
      }
    }
    if(input.binding){
      const account=safeAccountId(explicit),guest=safeGuestId(input.guestId);
      const channel=input.binding.channel;
      if(!['telegram','vk','email','phone','whatsapp','max'].includes(channel))return null;
      const raw=exactIdentifier(input.binding.authenticatedExternalRef,320,'external_ref');
      const hash=createHash('sha256').update(JSON.stringify([account,channel,channel==='email'?raw.toLowerCase():raw])).digest('hex');
      const row=await maybeOne(db.from('guest_memory_channel_bindings').select('*').eq('account_id',account).eq('guest_id',guest).eq('channel',channel).eq('external_ref_hash',hash));
      if(!row||row.account_id!==account||row.guest_id!==guest||row.channel!==channel||row.external_ref_hash!==hash||!isGuestMemoryFresh(row.verified_at))return null;
      owners.push(account);
    }
    return owners.length && owners.every(owner=>owner===owners[0]&&(!explicit||owner===explicit)) ? owners[0] : null;
  } catch {
    // Missing, conflicting or unreadable evidence cannot authorize memory access.
    return null;
  }
}

/** Resolve persisted review provenance identically for read, edit and handoff. */
export async function resolveReviewGuestMemoryScope(review: {
  accountId?: string | null;
  channel: string;
  propertyId?: string | null;
  reservationId?: string | null;
  source?: Record<string, unknown> | null;
}, db: SupabaseLike = supabase as unknown as SupabaseLike) {
  const { accountId, propertyId, channel } = review;
  const guestId = review.source?.guest_id;
  const reservationId = review.reservationId;
  if (!accountId || accountId === 'legacy' || !propertyId || !reservationId || typeof guestId !== 'string'
      || !guestId || guestId.length > 120 || /\s/u.test(guestId)) return null;
  const marker = review.source?.reservation_source;
  if (marker != null && (marker !== 'telegram' || channel !== 'telegram')) return null;
  if (review.source?.source === 'guest_lifecycle_v1') {
    if (marker != null) return null;
    try {
      const owner = await resolveGuestMemoryAccountId({ accountId, propertyId, db });
      if (owner !== accountId) return null;
      const row = await maybeOne(db.from('booking_ops_records').select('id,booking_id,property_id,account_id')
        .eq('id', reservationId).eq('account_id', accountId).eq('property_id', propertyId));
      if (!row || row.id !== reservationId || row.account_id !== accountId || row.property_id !== propertyId
          || typeof row.booking_id !== 'string' || !row.booking_id) return null;
      const source = () => db.from('tg_guest_reservations').select('id,booking_id,property_id,guest_id')
        .eq('property_id', propertyId).eq('guest_id', guestId);
      const direct = await maybeOne(source().eq('id', row.booking_id));
      const linked = await maybeOne(source().eq('booking_id', row.booking_id));
      if (direct && linked && direct.id !== linked.id) return null;
      const guest = direct ?? linked;
      if (!guest || guest.property_id !== propertyId || guest.guest_id !== guestId
          || (guest.id !== row.booking_id && guest.booking_id !== row.booking_id)) return null;
      return { accountId, guestId };
    } catch { return null; }
  }
  if (channel !== 'telegram') return null;
  const owner = await resolveGuestMemoryAccountId({ accountId, propertyId, reservationId, guestId,
    reservationSource: 'telegram', db });
  return owner === accountId ? { accountId, guestId } : null;
}

function safeSourceRef(value: unknown): string | null {
  const sourceRef = boundedText(value, 160);
  return sourceRef || null;
}

function safeConfidence(value: unknown): number {
  const confidence = Number(value ?? 1);
  if (!Number.isFinite(confidence)) return 1;
  return Math.max(0, Math.min(1, confidence));
}

export function containsForbiddenGuestMemoryContent(value: unknown): boolean {
  const text = String(value ?? '');
  const compactDigits = text.replace(/[^0-9]/g, '');
  return (
    /(?:door[_\s-]?code|код\s+(?:двери|замка)|парол[ья])\s*[:=]\s*\S+/iu.test(text) ||
    /(?:passport|паспорт|document[_\s-]?contents?|данные\s+документ)/iu.test(text) ||
    /(?:raw[_\s-]?(?:voice|audio)|recording[_\s-]?url|transcript[_\s-]?(?:body|text)|полная\s+расшифровка)/iu.test(text) ||
    /(?:card[_\s-]?(?:number|data)|cvv|cvc|данные\s+карт)/iu.test(text) ||
    compactDigits.length >= 13
  );
}

function assertSafeMemoryText(value: unknown, max: number, field: string): string {
  const text = boundedText(value, max);
  if (!text) throw new Error(`${field}_required`);
  if (containsForbiddenGuestMemoryContent(text)) throw new Error('forbidden_sensitive_memory_content');
  return text;
}

async function responseData(query: any): Promise<any> {
  const response = typeof query?.then === 'function' ? await query : await Promise.resolve(query);
  if (response?.error) throw new Error(response.error.message ?? 'guest_memory_query_failed');
  return response?.data ?? null;
}

async function maybeOne(query: any): Promise<any | null> {
  const response = typeof query?.maybeSingle === 'function' ? await query.maybeSingle() : await query;
  if (response?.error) {
    throw new Error(response.error.message ?? 'guest_memory_query_failed');
  }
  const data = response?.data ?? null;
  return Array.isArray(data) ? (data.length === 1 ? data[0] : null) : data;
}

function corporateProfileFromRow(value: unknown, now: Date = new Date()): CorporateGuestProfile | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.source !== 'verified_booking' && row.source !== 'operator_confirmed') return undefined;
  if (!isGuestMemoryFresh(row.verifiedAt, now)) return undefined;
  try {
    return {
      companyId: exactIdentifier(row.companyId, 120, 'company_id'),
      companyName: assertSafeMemoryText(row.companyName, 160, 'company_name'),
      source: row.source,
      sourceRef: exactIdentifier(row.sourceRef, 160, 'corporate_source_ref'),
      verifiedAt: String(row.verifiedAt),
    };
  } catch { return undefined; }
}

function profileFromRow(row: any): GuestMemoryProfile | null {
  if (!row?.guest_id) return null;
  const corporateProfile = corporateProfileFromRow(row.corporate_profile);
  return {
    ...(corporateProfile ? { corporateProfile } : {}),
    guestId: String(row.guest_id),
    preferredLanguage: row.preferred_language === 'ru' || row.preferred_language === 'en'
      ? row.preferred_language
      : null,
    preferredCommunicationMode: row.preferred_communication_mode === 'voice' || row.preferred_communication_mode === 'text'
      ? row.preferred_communication_mode
      : null,
    stayCount: Math.max(0, Number(row.stay_count) || 0),
    firstSeenAt: String(row.first_seen_at ?? row.created_at ?? ''),
    lastSeenAt: String(row.last_seen_at ?? row.updated_at ?? ''),
    lastStayAt: row.last_stay_at ? String(row.last_stay_at) : null,
  };
}

function preferenceFromRow(row: any): GuestMemoryPreference | null {
  if (!row?.id || !PREFERENCE_KEYS.has(row.preference_key)) return null;
  if (!SOURCES.has(row.source_kind)) return null;
  return {
    id: String(row.id),
    key: row.preference_key,
    value: boundedText(row.preference_value, 240),
    source: row.source_kind,
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    confidence: safeConfidence(row.confidence),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
  };
}

function eventFromRow(row: any): GuestMemoryEvent | null {
  if (!row?.id || !EVENT_TYPES.has(row.event_type)) return null;
  if (!SOURCES.has(row.source_kind) || row.source_kind === 'explicit_guest') return null;
  return {
    id: String(row.id),
    type: row.event_type,
    summary: boundedText(row.summary, 600),
    bookingReference: row.booking_reference ? boundedText(row.booking_reference, 80) : null,
    source: row.source_kind,
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    confidence: safeConfidence(row.confidence),
    occurredAt: String(row.occurred_at ?? row.created_at ?? ''),
    createdAt: String(row.created_at ?? ''),
    historyOnly: row.event_type === 'late_checkout_history',
  };
}

export function boundGuestLongTermMemory(memory: GuestLongTermMemory, now: Date = new Date()): GuestLongTermMemory {
  const preferences = memory.preferences
    .filter(item => PREFERENCE_KEYS.has(item.key) && isGuestMemoryFresh(item.updatedAt, now)
      && !containsForbiddenGuestMemoryContent(item.value))
    .slice(0, GUEST_MEMORY_MAX_PREFERENCES);
  const events = memory.events
    .filter(item => EVENT_TYPES.has(item.type) && isGuestMemoryFresh(item.occurredAt, now)
      && !containsForbiddenGuestMemoryContent(item.summary))
    .slice(0, GUEST_MEMORY_MAX_EVENTS);
  let profile: GuestMemoryProfile | null = null;
  if (memory.profile && isGuestMemoryFresh(memory.profile.lastSeenAt, now)) {
    const { corporateProfile, ...base } = memory.profile;
    const validCorporate = corporateProfileFromRow(corporateProfile, now);
    profile = {
      ...base,
      ...(isGuestMemoryFresh(base.lastStayAt, now) ? {} : { lastStayAt: null, stayCount: 0 }),
      ...(validCorporate ? { corporateProfile: validCorporate } : {}),
    };
  }
  return { profile, preferences, events };
}

export async function loadGuestLongTermMemory(
  scope: GuestMemoryScope,
  db: SupabaseLike = supabase as unknown as SupabaseLike,
): Promise<GuestLongTermMemory> {
  const accountId = safeAccountId(scope.accountId);
  const guestId = safeGuestId(scope.guestId);
  const now=new Date();
  const cutoff=guestMemoryCutoff(now).toISOString();
  const upper=now.toISOString();
  const [profileRow, preferenceRows, eventRows] = await Promise.all([
    maybeOne(db.from('guest_memory_profiles').select('*').eq('account_id', accountId).eq('guest_id', guestId)),
    responseData(
      db.from('guest_memory_preferences')
        .select('*')
        .eq('account_id', accountId)
        .eq('guest_id', guestId)
        .eq('status', 'active')
        .gte('updated_at',cutoff).lte('updated_at',upper)
        .order('updated_at', { ascending: false })
        .limit(GUEST_MEMORY_MAX_PREFERENCES),
    ),
    responseData(
      db.from('guest_memory_events')
        .select('*')
        .eq('account_id', accountId)
        .eq('guest_id', guestId)
        .eq('status', 'active')
        .gte('occurred_at',cutoff).lte('occurred_at',upper)
        .order('occurred_at', { ascending: false })
        .limit(GUEST_MEMORY_MAX_EVENTS),
    ),
  ]);
  const scoped = (row: any) => row?.account_id === accountId && row?.guest_id === guestId;
  return boundGuestLongTermMemory({
    profile: scoped(profileRow) ? profileFromRow(profileRow) : null,
    preferences: (Array.isArray(preferenceRows) ? preferenceRows : []).filter(scoped).map(preferenceFromRow).filter(Boolean) as GuestMemoryPreference[],
    events: (Array.isArray(eventRows) ? eventRows : []).filter(scoped).map(eventFromRow).filter(Boolean) as GuestMemoryEvent[],
  });
}

export async function recordGuestSeen(input: {
  accountId: string;
  guestId: string;
  preferredLanguage?: GuestMemoryLanguage | null;
  preferredCommunicationMode?: GuestCommunicationMode | null;
  source?: 'explicit_guest' | 'deterministic_system';
  seenAt?: string;
  db?: SupabaseLike;
}): Promise<void> {
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  const source = input.source ?? 'deterministic_system';
  const accountId = safeAccountId(input.accountId);
  const guestId = safeGuestId(input.guestId);
  const seenAt = input.seenAt ?? new Date().toISOString();
  if (!isGuestMemoryFresh(seenAt)) throw new Error('guest_memory_seen_outside_retention');
  const prior = await maybeOne(db.from('guest_memory_profiles').select('*').eq('account_id', accountId).eq('guest_id', guestId));
  if (prior && (prior.account_id !== accountId || prior.guest_id !== guestId)) throw new Error('guest_memory_scope_conflict');
  const expired = prior && !isGuestMemoryFresh(prior.last_seen_at);
  const record: Record<string, unknown> = {
    account_id: accountId,
    guest_id: guestId,
    last_seen_at: prior && !expired && Date.parse(prior.last_seen_at) > Date.parse(seenAt) ? prior.last_seen_at : seenAt,
    ...(expired ? {
      first_seen_at: seenAt, preferred_language: null, preferred_language_source: null,
      preferred_communication_mode: null, preferred_communication_mode_source: null,
      stay_count: 0, last_stay_at: null, corporate_profile: null,
    } : {}),
  };
  if (input.preferredLanguage === 'ru' || input.preferredLanguage === 'en') {
    record.preferred_language = input.preferredLanguage;
    record.preferred_language_source = source;
  }
  if (input.preferredCommunicationMode === 'text' || input.preferredCommunicationMode === 'voice') {
    record.preferred_communication_mode = input.preferredCommunicationMode;
    record.preferred_communication_mode_source = source;
  }
  await responseData(db.from('guest_memory_profiles').upsert(record, { onConflict: 'account_id,guest_id' }));
}

/** Server-only confirmation from a verified booking or authorized operator.
 * Company affiliation is not a personal identity or authorization credential.
 */
export async function recordVerifiedCorporateGuestProfile(input: GuestMemoryScope & {
  companyId: string;
  companyName: string;
  source: 'verified_booking' | 'operator_confirmed';
  sourceRef: string;
  db?: SupabaseLike;
}): Promise<CorporateGuestProfile> {
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  const profile = corporateProfileFromRow({
    companyId: input.companyId, companyName: input.companyName, source: input.source,
    sourceRef: input.sourceRef, verifiedAt: new Date().toISOString(),
  });
  if (!profile) throw new Error('corporate_profile_verification_required');
  const accountId = safeAccountId(input.accountId);
  const guestId = safeGuestId(input.guestId);
  await recordGuestSeen({ accountId, guestId, db });
  await responseData(db.from('guest_memory_profiles').update({ corporate_profile: profile })
    .eq('account_id', accountId).eq('guest_id', guestId));
  return profile;
}

export async function upsertGuestPreference(input: {
  accountId: string;
  guestId: string;
  key: GuestPreferenceKey;
  value: string;
  source: GuestMemorySource;
  sourceRef?: string | null;
  confidence?: number;
  db?: SupabaseLike;
}): Promise<void> {
  if (!PREFERENCE_KEYS.has(input.key)) throw new Error('unsupported_preference_key');
  if (!SOURCES.has(input.source)) throw new Error('unsupported_memory_source');
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  await responseData(db.from('guest_memory_preferences').upsert({
    account_id: safeAccountId(input.accountId),
    guest_id: safeGuestId(input.guestId),
    preference_key: input.key,
    preference_value: assertSafeMemoryText(input.value, 240, 'preference_value'),
    source_kind: input.source,
    source_ref: safeSourceRef(input.sourceRef),
    confidence: safeConfidence(input.confidence),
    status: 'active',
  }, { onConflict: 'account_id,guest_id,preference_key' }));
}

export async function recordVerifiedStay(input: {
  accountId: string;
  guestId: string;
  occurredAt?: string;
  bookingReference?: string | null;
  sourceRef?: string | null;
  summary?: string;
  db?: SupabaseLike;
}): Promise<{ stayCount: number }> {
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  const accountId = safeAccountId(input.accountId);
  const guestId = safeGuestId(input.guestId);
  const occurredAt = input.occurredAt ?? new Date().toISOString();
  if (!isGuestMemoryFresh(occurredAt)) throw new Error('guest_memory_stay_outside_retention');
  const memory = await loadGuestLongTermMemory({ accountId, guestId }, db);
  const stayCount = (memory.profile?.stayCount ?? 0) + 1;
  await recordGuestSeen({ accountId, guestId, seenAt: occurredAt, db });
  await responseData(db.from('guest_memory_profiles').upsert({
    account_id: accountId,
    guest_id: guestId,
    stay_count: stayCount,
    last_stay_at: occurredAt,
    last_seen_at: occurredAt,
  }, { onConflict: 'account_id,guest_id' }));
  await recordGuestOperationalEvent({
    accountId,
    guestId,
    type: 'booking_verified',
    summary: input.summary ?? 'Подтверждённое бронирование',
    source: 'verified_booking',
    sourceRef: input.sourceRef,
    bookingReference: input.bookingReference,
    occurredAt,
    db,
  });
  return { stayCount };
}

export async function recordGuestOperationalEvent(input: {
  accountId: string;
  guestId: string;
  type: GuestMemoryEventType;
  summary: string;
  source: Exclude<GuestMemorySource, 'explicit_guest'>;
  sourceRef?: string | null;
  bookingReference?: string | null;
  confidence?: number;
  occurredAt?: string;
  db?: SupabaseLike;
}): Promise<void> {
  if (!EVENT_TYPES.has(input.type)) throw new Error('unsupported_memory_event_type');
  if (!SOURCES.has(input.source) || (input.source as string) === 'explicit_guest') {
    throw new Error('unverified_memory_event_source');
  }
  const occurredAt = input.occurredAt ?? new Date().toISOString();
  if (!isGuestMemoryFresh(occurredAt)) throw new Error('guest_memory_event_outside_retention');
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  await responseData(db.from('guest_memory_events').insert({
    account_id: safeAccountId(input.accountId),
    guest_id: safeGuestId(input.guestId),
    event_type: input.type,
    summary: assertSafeMemoryText(input.summary, 600, 'event_summary'),
    booking_reference: input.bookingReference ? assertSafeMemoryText(input.bookingReference, 80, 'booking_reference') : null,
    source_kind: input.source,
    source_ref: safeSourceRef(input.sourceRef),
    confidence: safeConfidence(input.confidence),
    status: 'active',
    occurred_at: occurredAt,
  }));
}

export async function correctGuestOperationalEvent(input: {
  accountId: string;
  guestId: string;
  itemId: string;
  summary: string;
  sourceRef?: string | null;
  db?: SupabaseLike;
}): Promise<void> {
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  await responseData(
    db.from('guest_memory_events')
      .update({
        summary: assertSafeMemoryText(input.summary, 600, 'event_summary'),
        source_kind: 'operator_confirmed',
        source_ref: safeSourceRef(input.sourceRef),
        confidence: 1,
        status: 'active',
      })
      .eq('account_id', safeAccountId(input.accountId))
      .eq('guest_id', safeGuestId(input.guestId))
      .eq('id', boundedText(input.itemId, 80)),
  );
}

export async function deleteGuestMemoryItem(input: {
  accountId: string;
  guestId: string;
  kind: 'preference' | 'event';
  itemId: string;
  db?: SupabaseLike;
}): Promise<void> {
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  const table = input.kind === 'preference' ? 'guest_memory_preferences' : 'guest_memory_events';
  await responseData(
    db.from(table)
      .update({ status: 'deleted' })
      .eq('account_id', safeAccountId(input.accountId))
      .eq('guest_id', safeGuestId(input.guestId))
      .eq('id', boundedText(input.itemId, 80)),
  );
}

export async function forgetGuestLongTermMemory(
  scope: GuestMemoryScope,
  db: SupabaseLike = supabase as unknown as SupabaseLike,
): Promise<void> {
  const accountId = safeAccountId(scope.accountId);
  const guestId = safeGuestId(scope.guestId);
  await responseData(db.from('guest_memory_channel_bindings').delete().eq('account_id', accountId).eq('guest_id', guestId));
  await responseData(db.from('guest_memory_preferences').delete().eq('account_id', accountId).eq('guest_id', guestId));
  await responseData(db.from('guest_memory_events').delete().eq('account_id', accountId).eq('guest_id', guestId));
  await responseData(db.from('guest_memory_profiles').delete().eq('account_id', accountId).eq('guest_id', guestId));
}

const RELEVANCE: Record<GuestPreferenceKey | GuestMemoryEventType, RegExp> = {
  quiet_room: /тих|тиш|шум|quiet|noise/iu,
  parking: /парков|машин|parking|car/iu,
  late_checkout: /поздн.*выезд|выезд.*поздн|late\s+check.?out/iu,
  accessibility: /доступн|коляск|пандус|лифт|accessib|wheelchair/iu,
  crib: /кроватк|младен|реб[её]н|crib|baby/iu,
  pet: /животн|собак|кошк|\bpets?\b|\bdogs?\b|\bcats?\b/iu,
  completed_stay: /прожив|брон|stay|booking/iu,
  booking_verified: /брон|booking|reservation/iu,
  maintenance_resolution: /ремонт|не\s+работ|полом|maintenance|broken/iu,
  operator_confirmed_resolution: /соглас|решен|оператор|agreement|operator/iu,
  refund_outcome: /возврат|компенсац|refund|compensation/iu,
  access_incident: /доступ|замок|не\s+могу\s+войти|access|lockout|lock/iu,
  house_rule_violation: /правил|тишин|курен|вечерин|rule|noise|smok/iu,
  late_checkout_history: /поздн.*выезд|late\s+check.?out/iu,
};

export function buildRelevantGuestMemoryContext(
  memory: GuestLongTermMemory,
  requestText: string,
): RelevantGuestMemoryContext {
  const bounded = boundGuestLongTermMemory(memory);
  const text = boundedText(requestText, 2_000);
  const firstSeenMs = Date.parse(bounded.profile?.firstSeenAt ?? '');
  const lastSeenMs = Date.parse(bounded.profile?.lastSeenAt ?? '');
  const returnedAfterSessionWindow = Number.isFinite(firstSeenMs) && Number.isFinite(lastSeenMs)
    ? lastSeenMs - firstSeenMs >= 24 * 60 * 60 * 1_000
    : false;
  const preferences = text
    ? bounded.preferences.filter((item) => RELEVANCE[item.key].test(text))
    : bounded.preferences;
  const events = (text
    ? bounded.events.filter((item) => RELEVANCE[item.type].test(text))
    : bounded.events
  ).slice(0, GUEST_MEMORY_CONTEXT_MAX_EVENTS);
  return {
    ...(bounded.profile?.corporateProfile && /corporat|company|business trip|invoice|командиров|организац|компани|корпоратив|сч[её]т/iu.test(text)
      ? { corporateProfile: bounded.profile.corporateProfile } : {}),
    preferredLanguage: bounded.profile?.preferredLanguage ?? null,
    preferredCommunicationMode: bounded.profile?.preferredCommunicationMode ?? null,
    returningGuest: returnedAfterSessionWindow || (bounded.profile?.stayCount ?? 0) > 0,
    stayCount: bounded.profile?.stayCount ?? 0,
    lastStayAt: bounded.profile?.lastStayAt ?? null,
    preferences,
    events,
  };
}

function clearlyUsesLanguage(text: string): GuestMemoryLanguage | null {
  const naturalWords = text.match(/[A-Za-zА-Яа-яЁё]{2,}/g) ?? [];
  if (naturalWords.length < 2) return null;
  const cyrillic = (text.match(/[А-Яа-яЁё]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (cyrillic >= 3 && cyrillic > latin * 1.5) return 'ru';
  if (latin >= 3 && latin > cyrillic * 1.5) return 'en';
  return null;
}

export function resolveLanguageWithGuestMemory(input: {
  messageText: string;
  detectedLanguage: GuestMemoryLanguage;
  memory: RelevantGuestMemoryContext | null | undefined;
}): GuestMemoryLanguage {
  if (/\b(?:switch|reply|speak)\s+(?:to|in)\s+(?:english|russian)\b|\b(?:english|russian) please\b|(?:переключись|ответь|говори).*(?:на\s+)?(?:английск|русск)/iu.test(input.messageText)) {
    return input.detectedLanguage;
  }
  const fragment = String(input.messageText ?? '').trim();
  if (
    /^(?=.{4,40}$)(?=.*\d)[A-ZА-Я0-9][A-ZА-Я0-9._/-]*$/iu.test(fragment) ||
    /^(?:до\s+|к\s+|until\s+|at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?$/iu.test(fragment)
  ) {
    return input.detectedLanguage;
  }
  return clearlyUsesLanguage(input.messageText) ?? input.memory?.preferredLanguage ?? input.detectedLanguage;
}

export function extractExplicitGuestPreferences(messageText: string): Array<{
  key: GuestPreferenceKey;
  value: string;
}> {
  const text = boundedText(messageText, 1_000);
  if (!text || /\b(?:может|возможно|наверное|probably|maybe|might)\b/iu.test(text)) return [];
  const explicit = /(?:я\s+(?:всегда\s+)?(?:предпочитаю|люблю|обычно\s+прошу)|мне\s+(?:всегда\s+)?нужн|i\s+(?:always\s+)?prefer|i\s+(?:usually|always)\s+need)/iu.test(text);
  if (!explicit) return [];
  const found: Array<{ key: GuestPreferenceKey; value: string }> = [];
  if (/тих|тиш|quiet/iu.test(text)) found.push({ key: 'quiet_room', value: 'Предпочитает тихое размещение' });
  if (/парков|parking/iu.test(text)) found.push({ key: 'parking', value: 'Обычно нужна парковка' });
  if (/поздн.*выезд|late\s+check.?out/iu.test(text)) found.push({ key: 'late_checkout', value: 'Часто запрашивает поздний выезд' });
  if (/пандус|коляск|доступн|wheelchair|accessib/iu.test(text)) found.push({ key: 'accessibility', value: 'Нужны условия доступности' });
  if (/кроватк|crib/iu.test(text)) found.push({ key: 'crib', value: 'Обычно нужна детская кроватка' });
  if (/животн|собак|кошк|\bpets?\b|\bdogs?\b|\bcats?\b/iu.test(text)) found.push({ key: 'pet', value: 'Путешествует с животным' });
  return found.slice(0, 3);
}

function extractExplicitProfilePreferences(messageText: string): {
  language: GuestMemoryLanguage | null;
  mode: GuestCommunicationMode | null;
} {
  const text = boundedText(messageText, 1_000);
  const explicit = /(?:предпочитаю|прошу|хочу|люблю|i\s+(?:would\s+)?prefer|please)/iu.test(text);
  if (!explicit) return { language: null, mode: null };
  const language = /(?:по-русски|на\s+русск|in\s+russian|russian\s+(?:language|please))/iu.test(text)
    ? 'ru'
    : /(?:по-английски|на\s+английск|in\s+english|english\s+(?:language|please))/iu.test(text)
      ? 'en'
      : null;
  const mode = /(?:текстом|текстов(?:ые|ыми)\s+сообщени|(?:by|via|and)\s+text|text\s+messages?)/iu.test(text)
    ? 'text'
    : /(?:голосом|голосов(?:ые|ыми)\s+сообщени|by\s+voice|voice\s+messages?)/iu.test(text)
      ? 'voice'
      : null;
  return { language, mode };
}

export function isExplicitGuestPreferenceOnlyMessage(messageText: string): boolean {
  const text = boundedText(messageText, 1_000);
  const profile = extractExplicitProfilePreferences(text);
  const preferences = extractExplicitGuestPreferences(text);
  if (!profile.language && !profile.mode && preferences.length === 0) return false;
  return !(
    /\?/u.test(text) ||
    /(?:не\s+работ|сломал|проблем|сроч|помог|подскаж|где\b|когда\b|как\b|почему\b|можно\s+ли|can\s+you|could\s+you|where\b|when\b|how\b|why\b|doesn['’]?t\s+work|not\s+working|broken|urgent|help\b)/iu.test(text)
  );
}

export async function observeGuestCommunication(input: {
  accountId: string;
  guestId: string;
  messageText: string;
  language: GuestMemoryLanguage;
  transport: string;
  sourceRef?: string | null;
  db?: SupabaseLike;
}): Promise<void> {
  if (containsForbiddenGuestMemoryContent(input.messageText)) {
    throw new Error('forbidden_sensitive_memory_content');
  }
  const explicitProfile = extractExplicitProfilePreferences(input.messageText);
  const mode: GuestCommunicationMode = explicitProfile.mode ?? (/voice|phone|audio/i.test(input.transport) ? 'voice' : 'text');
  const db = input.db ?? (supabase as unknown as SupabaseLike);
  const preferences = extractExplicitGuestPreferences(input.messageText);
  await recordGuestSeen({
    accountId: input.accountId,
    guestId: input.guestId,
    preferredLanguage: explicitProfile.language ?? clearlyUsesLanguage(input.messageText) ?? input.language,
    preferredCommunicationMode: mode,
    source: 'deterministic_system',
    db,
  });
  await Promise.all(preferences.map((preference) => upsertGuestPreference({
    accountId: input.accountId,
    guestId: input.guestId,
    ...preference,
    source: 'explicit_guest',
    sourceRef: input.sourceRef,
    confidence: 1,
    db,
  })));
}

export async function observeResolvedGuestInbound(input: {
  accountId?: string | null;
  propertyId?: string | null;
  reservationId?: string | null;
  reservationSource?: 'telegram';
  guestId: string | null | undefined;
  binding?: MemoryBindingEvidence;
  senderIdentity: string | null | undefined;
  messageText: string;
  language: GuestMemoryLanguage;
  transport: string;
  sourceRef?: string | null;
  db?: SupabaseLike;
}): Promise<GuestMemoryInboundObservation> {
  const eligible = Boolean(input.guestId) && (input.senderIdentity === 'guest' || input.senderIdentity === 'test_guest');
  if (!eligible) return { observed: false, preferenceOnly: false, sensitiveRejected: false };
  if (containsForbiddenGuestMemoryContent(input.messageText)) {
    return { observed: false, preferenceOnly: false, sensitiveRejected: true };
  }
  const accountId = await resolveGuestMemoryAccountId(input);
  if (!accountId) return { observed: false, preferenceOnly: false, sensitiveRejected: false };
  await observeGuestCommunication({
    accountId,
    guestId: input.guestId!,
    messageText: input.messageText,
    language: input.language,
    transport: input.transport,
    sourceRef: input.sourceRef,
    db: input.db,
  });
  return {
    observed: true,
    preferenceOnly: isExplicitGuestPreferenceOnlyMessage(input.messageText),
    sensitiveRejected: false,
  };
}

export async function loadRelevantGuestMemory(input: {
  accountId?: string | null;
  propertyId?: string | null;
  reservationId?: string | null;
  reservationSource?: 'telegram';
  guestId: string | null | undefined;
  binding?: MemoryBindingEvidence;
  requestText: string;
  db?: SupabaseLike;
}): Promise<RelevantGuestMemoryContext | null> {
  if (!input.guestId) return null;
  try {
    const accountId = await resolveGuestMemoryAccountId(input);
    if (!accountId) return null;
    const memory = await loadGuestLongTermMemory({ accountId, guestId: input.guestId }, input.db);
    return buildRelevantGuestMemoryContext(memory, input.requestText);
  } catch (error) {
    console.warn('[guest-long-term-memory] load failed', {
      guestId: boundedText(input.guestId, 120),
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
