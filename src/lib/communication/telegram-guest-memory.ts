import { supabase } from '@/lib/supabase';
import { loadGuestLongTermMemory, resolveGuestMemoryAccountId } from './guest-long-term-memory';

export type TelegramGuestIdentityStatus = 'unknown' | 'unverified' | 'partially_verified' | 'verified';

export type TelegramGuestIdentityResolutionV1 = {
  telegram_chat_id: number;
  account_id?: string | null;
  phone: string | null;
  booking_id: string | null;
  guest_id: string | null;
  status: TelegramGuestIdentityStatus;
  confidence: number;
  current_reservation: {
    reservation_id: string;
    property_id: string | null;
    guest_name: string | null;
    check_in: string | null;
    check_out: string | null;
  } | null;
  returning_guest_profile: {
    guest_id: string;
    phone: string | null;
    display_name: string | null;
    stays_count: number | null;
  } | null;
  suspicious: boolean;
  reason: string;
};

type SupabaseLike = { from: (table: string) => any };

function normalizePhone(phone: string | null | undefined): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  if (digits.length === 11 && digits.startsWith('8')) return `7${digits.slice(1)}`;
  return digits;
}

export function extractPhoneFromTelegramText(text: string): string | null {
  const raw = String(text ?? '');
  const m = raw.match(/(?:\+?\d[\d\s().-]{8,}\d)/);
  return normalizePhone(m?.[0] ?? null);
}

export function extractBookingIdFromTelegramText(text: string): string | null {
  const raw = String(text ?? '').trim();
  const m =
    raw.match(/(?:брон[ьиь]?|бронировани[ея]|booking|reservation|номер\s+брони|№)\s*[:#№-]?\s*([A-ZА-ЯЁ0-9][A-ZА-ЯЁ0-9-]{3,})/iu) ??
    raw.match(/^(?=[A-ZА-ЯЁ0-9-]{5,}$)(?=.*\d)[A-ZА-ЯЁ0-9][A-ZА-ЯЁ0-9-]+$/iu);
  const value = String(m?.[1] ?? m?.[0] ?? '').replace(/[.,;:]+$/g, '').trim();
  return value ? value.toUpperCase() : null;
}

async function checkedRows(q: any): Promise<any[] | null> {
  try {
    const response = await q;
    if (response?.error || !Array.isArray(response?.data)) return null;
    return response.data;
  } catch { return null; }
}

function reservationShape(row: any): TelegramGuestIdentityResolutionV1['current_reservation'] {
  if (!row) return null;
  return {
    reservation_id: String(row.id ?? row.booking_id ?? row.reservation_id ?? ''),
    property_id: row.property_id ? String(row.property_id) : null,
    guest_name: row.guest_name ?? null,
    check_in: row.check_in ?? null,
    check_out: row.check_out ?? null,
  };
}

function hasSamePhone(a: string | null, b: string | null): boolean {
  return Boolean(a && b && normalizePhone(a) === normalizePhone(b));
}

export function canRevealTelegramAccessDetails(identity: TelegramGuestIdentityResolutionV1 | null | undefined): boolean {
  return identity?.status === 'verified' && Boolean(identity.account_id && identity.guest_id && identity.current_reservation?.reservation_id) && identity.confidence >= 0.85 && !identity.suspicious;
}

export function buildUnverifiedAccessReplyRu(): string {
  return 'Поняла, это срочно. Уже передаю оператору по доступу. В целях безопасности код двери отправим только после проверки брони.';
}

export async function resolveTelegramGuestIdentityV1(params: {
  telegram_chat_id: number;
  text?: string;
  phone?: string | null;
  booking_id?: string | null;
  /** Trusted account assertion from the server, not from incoming text. */
  accountId?: string | null;
  /** Server-verified reservation scope, not identifiers supplied by a guest. */
  verifiedReservation?: {reservationId:string;guestId:string;propertyId:string};
  db?: SupabaseLike;
}): Promise<TelegramGuestIdentityResolutionV1> {
  const db = params.db ?? (supabase as unknown as SupabaseLike);
  const chatId = Number(params.telegram_chat_id);
  const phone = normalizePhone(params.phone) ?? extractPhoneFromTelegramText(params.text ?? '');
  const bookingId = (params.booking_id ?? extractBookingIdFromTelegramText(params.text ?? '') ?? '').trim().toUpperCase() || null;

  const base = (overrides: Partial<TelegramGuestIdentityResolutionV1>): TelegramGuestIdentityResolutionV1 => ({
    telegram_chat_id: chatId,
    phone,
    booking_id: bookingId,
    guest_id: null,
    status: 'unknown',
    confidence: 0,
    current_reservation: null,
    returning_guest_profile: null,
    suspicious: false,
    reason: 'no_identity_evidence',
    ...overrides,
  });

  if (!Number.isSafeInteger(chatId) || chatId <= 0) return base({ reason: 'private_chat_required' });

  const suspiciousByChat = await checkedRows(
    db.from('tg_suspicious_users').select('telegram_chat_id').eq('telegram_chat_id', chatId).limit(1),
  );
  const suspiciousByPhone = phone ? await checkedRows(
    db.from('tg_suspicious_users').select('telegram_chat_id').eq('phone', phone).limit(1),
  ) : [];
  if (!suspiciousByChat || !suspiciousByPhone) return base({ reason: 'identity_evidence_unavailable' });
  if (suspiciousByChat.length || suspiciousByPhone.length) {
    return base({ suspicious: true, reason: 'suspicious_user_match' });
  }

  // Only reservations already durably linked to the authenticated Telegram
  // chat may establish identity. Typed identifiers are candidates, not proof.
  let linkedQuery=db.from('tg_guest_reservations')
    .select('id, booking_id, property_id, guest_id, guest_name, phone, guest_phone, check_in, check_out, chat_id')
    .eq('chat_id', chatId);
  const verified=params.verifiedReservation;
  if(verified){
    if(!params.accountId||!verified.reservationId||!verified.guestId||!verified.propertyId)return base({reason:'verified_scope_required'});
    linkedQuery=linkedQuery.eq('id',verified.reservationId).eq('guest_id',verified.guestId).eq('property_id',verified.propertyId);
  }
  const linkedRows = await checkedRows(linkedQuery.limit(10));
  if (!linkedRows) return base({ reason: 'identity_evidence_unavailable' });
  const candidates = linkedRows.filter(row => Number(row.chat_id) === chatId && row.guest_id && row.property_id
    && (!verified||(String(row.id)===verified.reservationId&&String(row.guest_id)===verified.guestId&&String(row.property_id)===verified.propertyId))
    && (!bookingId || [row.id, row.booking_id].some(value => String(value ?? '').toUpperCase() === bookingId)));
  if (candidates.length !== 1) return base({
    status: candidates.length > 1 || linkedRows.length ? 'partially_verified' : bookingId || phone ? 'unverified' : 'unknown',
    reason: candidates.length > 1 ? 'ambiguous_linked_reservation' : 'verified_chat_reservation_required',
  });

  const reservation = candidates[0];
  const accountId = await resolveGuestMemoryAccountId({
    accountId: params.accountId, propertyId: String(reservation.property_id), db,
  });
  if (!accountId) return base({ status: 'unverified', reason: 'account_scope_required' });
  const guestId = String(reservation.guest_id);
  const identities = await checkedRows(db.from('tg_guest_identities')
    .select('guest_id, telegram_chat_id').eq('telegram_chat_id', chatId).limit(2));
  if (!identities) return base({ reason: 'identity_evidence_unavailable' });
  if (identities.length > 1 || identities.some(row => String(row.guest_id) !== guestId || Number(row.telegram_chat_id) !== chatId)) {
    return base({ status: 'unverified', reason: 'conflicting_chat_identity' });
  }
  const reservationPhone = normalizePhone(reservation.phone ?? reservation.guest_phone ?? null);
  if (phone && reservationPhone && !hasSamePhone(phone, reservationPhone)) {
    return base({ status: 'unverified', reason: 'provided_phone_conflict' });
  }
  // Returning profile comes exclusively from account-scoped 24-month memory.
  const memory = await loadGuestLongTermMemory({ accountId, guestId }, db).catch(() => null);
  return base({
    account_id: accountId,
    guest_id: guestId,
    status: 'verified',
    confidence: 0.95,
    current_reservation: reservationShape(reservation),
    returning_guest_profile: memory?.profile ? {
      guest_id: guestId, phone: null, display_name: null, stays_count: memory.profile.stayCount,
    } : null,
    reason: 'verified_chat_account_reservation',
  });
}
