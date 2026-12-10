import { createHash } from 'node:crypto';
import { supabase } from '@/lib/supabase';
import { InboundMessageEnvelope, IdentityResolution, ReservationMatchResult, type TelegramUpdate } from './types';
import { isGuestMemoryFresh, loadGuestLongTermMemory, resolveGuestMemoryAccountId } from './guest-long-term-memory';

type BindingDb = { from: (table: string) => any };
export type VerifiedChannel = 'telegram' | 'vk' | 'email' | 'phone' | 'whatsapp' | 'max';
const verifiedChannels = new Set<string>(['telegram', 'vk', 'email', 'phone', 'whatsapp', 'max']);
type VerifiedBindingProof = {
  accountId: string; guestId: string; channel: VerifiedChannel; externalRef: string;
  source: 'verified_booking' | 'operator_confirmed'; sourceRef: string;
};
/** Only trusted server callers may assert this scope; never read it from message metadata. */
export type VerifiedInboundScope = { accountId: string; authenticatedExternalRef: string; db?: BindingDb };

function bindingId(value: string, limit: number): string {
  if (typeof value !== 'string' || !value || value.length > limit || value.trim() !== value || /\s/u.test(value)) {
    throw new Error('invalid_verified_binding_identifier');
  }
  return value;
}

function bindingKey(accountId: string, channel: string, externalRef: string) {
  const account = bindingId(accountId, 120);
  if (!verifiedChannels.has(channel)) throw new Error('unsupported_verified_channel');
  const raw = bindingId(externalRef, 320);
  const ref = channel === 'email' ? raw.toLowerCase() : raw;
  return { account, hash: createHash('sha256').update(JSON.stringify([account, channel, ref])).digest('hex') };
}

async function verifiedBindingRow(db: BindingDb, accountId: string, channel: string, externalRef: string) {
  const { account, hash } = bindingKey(accountId, channel, externalRef);
  const result = await db.from('guest_memory_channel_bindings').select('*')
    .eq('account_id', account).eq('channel', channel).eq('external_ref_hash', hash).maybeSingle();
  if (result.error) throw new Error('verified_binding_lookup_failed');
  const row = result.data;
  if (!row) return null;
  if (row.account_id !== account || row.channel !== channel || row.external_ref_hash !== hash) {
    throw new Error('verified_binding_scope_conflict');
  }
  return row;
}

/** Authorized operator / verified booking boundary. No auto-merge or reassignment.
 * A scoped durable profile must exist. Database uniqueness settles concurrent inserts.
 */
export async function recordVerifiedGuestChannelBinding(
  proof: VerifiedBindingProof, db: BindingDb = supabase as unknown as BindingDb,
): Promise<void> {
  const { account, hash } = bindingKey(proof.accountId, proof.channel, proof.externalRef);
  const guestId = bindingId(proof.guestId, 120);
  const sourceRef = bindingId(proof.sourceRef, 160);
  if (proof.source !== 'verified_booking' && proof.source !== 'operator_confirmed') throw new Error('verified_binding_proof_required');
  const memory = await loadGuestLongTermMemory({ accountId: account, guestId }, db);
  if (!memory.profile) throw new Error('verified_binding_scoped_profile_required');
  const existing = await verifiedBindingRow(db, account, proof.channel, proof.externalRef);
  if (existing) {
    if (existing.guest_id !== guestId) throw new Error('verified_binding_conflict');
    if (existing.source_kind === proof.source && existing.source_ref === sourceRef) {
      if (isGuestMemoryFresh(existing.verified_at)) return;
      throw new Error('verified_binding_new_proof_required');
    }
    // A new independent proof may renew only the same guest's existing link.
    const renewal = await db.from('guest_memory_channel_bindings').update({
      source_kind: proof.source, source_ref: sourceRef, verified_at: new Date().toISOString(),
    }).eq('account_id', account).eq('channel', proof.channel).eq('external_ref_hash', hash).eq('guest_id', guestId);
    if (renewal.error) throw new Error('verified_binding_renew_failed');
    return;
  }
  const inserted = await db.from('guest_memory_channel_bindings').insert({
    account_id: account, guest_id: guestId, channel: proof.channel, external_ref_hash: hash,
    source_kind: proof.source, source_ref: sourceRef, verified_at: new Date().toISOString(),
  });
  if (inserted.error) {
    const winner = await verifiedBindingRow(db, account, proof.channel, proof.externalRef);
    if (winner?.guest_id === guestId && isGuestMemoryFresh(winner.verified_at)) return;
    throw new Error('verified_binding_conflict');
  }
}

export async function resolveVerifiedGuestChannelBinding(
  input: { accountId: string; channel: string; authenticatedExternalRef: string },
  db: BindingDb = supabase as unknown as BindingDb,
): Promise<string | null> {
  try {
    const row = await verifiedBindingRow(db, input.accountId, input.channel, input.authenticatedExternalRef);
    if (!row || !isGuestMemoryFresh(row.verified_at)) return null;
    const memory = await loadGuestLongTermMemory({ accountId: input.accountId, guestId: row.guest_id }, db);
    return memory.profile?.guestId === row.guest_id ? row.guest_id : null;
  } catch { return null; }
}
/**
 * Called only after webhook verification and durable receipt ownership.
 * An ordinary private chat must have the same authenticated actor and chat.
 * No new binding is created here. Existing bindings (even expired ones) stay
 * on the scoped path; a lookup failure is not treated as an absent binding.
 */
export async function verifiedTelegramReceiptGuestScope(
  accountId: string | null | undefined, update: TelegramUpdate,
  db: BindingDb = supabase as unknown as BindingDb,
): Promise<VerifiedInboundScope | undefined> {
  const message = update.edited_message ?? update.message;
  const chat = message?.chat?.id;
  const actor = message?.from?.id;
  if (update.callback_query || !accountId || !Number.isSafeInteger(chat) || chat! <= 0 ||
      !Number.isSafeInteger(actor) || actor !== chat) return undefined;
  const authenticatedExternalRef = String(actor);
  const existing = await verifiedBindingRow(db, accountId, 'telegram', authenticatedExternalRef);
  return existing ? { accountId, authenticatedExternalRef, db } : undefined;
}

import { createOrMergeIdentity, resolveGuestIdentity } from './identity';
import { matchReservation } from './reservation';
import { auditIdentityDecision } from './audit';
import { loadAutonomousSession } from './conversation-session-store';
import { isTelegramTestGuestIdentity } from './telegram-test-guest-identity';

/**
 * Bind an inbound envelope to business entities (reservation/property/lead)
 * and classify a role for routing and session state.
 */
export async function bindIdentity(envelope: InboundMessageEnvelope, verifiedScope?: VerifiedInboundScope): Promise<IdentityResolution> {
  if (verifiedScope) {
    const sender = envelope.channel === 'email' ? envelope.externalUserId.toLowerCase() : envelope.externalUserId;
    const authenticated = envelope.channel === 'email'
      ? verifiedScope.authenticatedExternalRef.toLowerCase() : verifiedScope.authenticatedExternalRef;
    if (sender !== authenticated) return { role: 'unknown', entityType: 'unknown',
      confidence: 0, status: 'unresolved', reason: 'verified_sender_scope_conflict' };
    // A verified adapter supplies its authenticated sender and account, not the
    // body metadata. No fallback to a global contact on a failed scoped lookup.
    const guestId = await resolveVerifiedGuestChannelBinding({
      accountId: verifiedScope.accountId, channel: envelope.channel,
      authenticatedExternalRef: verifiedScope.authenticatedExternalRef,
    }, verifiedScope.db);
    if (!guestId) return { role: 'unknown', entityType: 'unknown', confidence: 0, status: 'unresolved', reason: 'verified_account_channel_binding_required' };
    const scoped: IdentityResolution = {
      role: 'guest', entityType: 'unknown', guestId, accountId: verifiedScope.accountId,
      confidence: 1, status: 'resolved', reason: 'verified_account_channel_binding',
    };
    // A verified channel proves the guest, not a particular reservation. Restore
    // reservation context only from an independently linked private Telegram
    // chat, the same guest and the same canonical property owner.
    if (envelope.channel === 'telegram' && envelope.chatId === verifiedScope.authenticatedExternalRef
        && envelope.externalUserId === verifiedScope.authenticatedExternalRef) {
      const chatId = Number(envelope.chatId);
      if (Number.isSafeInteger(chatId) && chatId > 0) {
        const booking = await matchReservation({ chatId }).catch(() => null);
        if (booking?.status === 'matched' && booking.matchedVia === 'telegram_chat'
            && booking.guestId === guestId && booking.propertyId && booking.reservationId) {
          const owner = await resolveGuestMemoryAccountId({ propertyId: booking.propertyId, db: verifiedScope.db });
          if (owner === verifiedScope.accountId) return {
            ...scoped, entityType: 'reservation', entityId: booking.reservationId,
            reservationId: booking.reservationId, propertyId: booking.propertyId,
          };
        }
      }
    }
    return scoped;
  }
  if (envelope.channel !== 'telegram') {
    return { role: 'unknown', entityType: 'unknown', confidence: 0,
      status: 'unresolved', reason: 'verified_account_channel_binding_required' };
  }
  const resolutionPath: string[] = [];
  const shouldCreateGuestIdentity = isTelegramTestGuestIdentity(envelope);
  // Resolve first. New Telegram senders must not become guests/leads just
  // because they wrote to the bot; creation is reserved for an explicit guest
  // test route or another later verified guest binding.
  let guest = shouldCreateGuestIdentity
    ? await createOrMergeIdentity(envelope).catch(() => null)
    : await resolveGuestIdentity(envelope).catch(() => null);
  if (guest) resolutionPath.push(shouldCreateGuestIdentity ? 'contact:createOrMergeIdentity' : 'contact:resolveGuestIdentity');

  // Prepare reservation match params
  const chatIdNum = envelope.channel === 'telegram' && envelope.chatId ? Number(envelope.chatId) : undefined;
  if (typeof chatIdNum === 'number' && Number.isFinite(chatIdNum)) resolutionPath.push('signal:chat_id');
  const phone = guest && guest.knownPhones && guest.knownPhones.length > 0 ? guest.knownPhones[0] : (envelope.phoneNumber ?? undefined);
  if (phone) resolutionPath.push('signal:phone');
  const guestName = guest ? `${guest.firstName ?? ''} ${guest.lastName ?? ''}`.trim() || undefined : undefined;
  if (guestName) resolutionPath.push('signal:guest_name');
  const bookingReference = envelope.metadata && (envelope.metadata['reservation_ref'] || envelope.metadata['bookingReference'] || envelope.metadata['booking_reference'])
    ? String(envelope.metadata['reservation_ref'] ?? envelope.metadata['bookingReference'] ?? envelope.metadata['booking_reference'])
    : undefined;
  if (bookingReference) resolutionPath.push('signal:booking_reference');
  const propertyLocation = envelope.metadata && (envelope.metadata['propertyLocation'] || envelope.metadata['property_location'])
    ? String(envelope.metadata['propertyLocation'] ?? envelope.metadata['property_location'])
    : undefined;
  if (propertyLocation) resolutionPath.push('signal:property_location');
  const checkInDate = envelope.metadata && envelope.metadata['checkInDate'] ? String(envelope.metadata['checkInDate']) : undefined;
  if (checkInDate) resolutionPath.push('signal:check_in_date');

  const params = {
    chatId: chatIdNum,
    phone,
    guestName,
    bookingReference,
    propertyLocation,
    checkInDate,
  };

  let reservation: ReservationMatchResult = await matchReservation(params).catch(() => ({ status: 'unmatched', confidence: 0 }));
  resolutionPath.push(`reservation:match:${reservation?.status ?? 'error'}`);
  const verifiedChatMatch = envelope.channel === 'telegram' && Number.isSafeInteger(chatIdNum)
    && chatIdNum! > 0 && reservation.matchedVia === 'telegram_chat';
  const conflictingGuest = Boolean(guest && reservation.guestId && guest.guestId !== reservation.guestId);
  if (reservation.status === 'matched' && (!reservation.guestId || conflictingGuest
      || (!verifiedChatMatch && guest?.guestId !== reservation.guestId))) {
    // A candidate lookup is not authentication. Do not retain reservation
    // identifiers or attach a new contact from a weak matching signal.
    reservation = { status: 'unmatched', confidence: 0 };
    resolutionPath.push('reservation:verification_required');
  }
  const verifiedAccountId = reservation.status === 'matched' && reservation.propertyId
    ? await resolveGuestMemoryAccountId({ propertyId: reservation.propertyId }) : null;
  if (reservation.status === 'matched' && !verifiedAccountId) {
    reservation = { status: 'unmatched', confidence: 0 };
    resolutionPath.push('reservation:account_scope_required');
  }
  if (!guest && reservation.status === 'matched' && verifiedChatMatch && reservation.guestId) {
    guest = await createOrMergeIdentity({ ...envelope, phoneNumber: undefined, email: undefined }, reservation.guestId).catch(() => null);
    if (guest?.guestId !== reservation.guestId) {
      guest = null;
      reservation = { status: 'unmatched', confidence: 0 };
    } else {
      resolutionPath.push('contact:createOrMergeIdentity:verified_reservation');
    }
  }

  // Simple role heuristics
  let role: IdentityResolution['role'] = 'unknown';
  let entityType: IdentityResolution['entityType'] = 'unknown';
  let entityId: string | undefined = undefined;
  let confidence = 0;
  let status: IdentityResolution['status'] = 'unresolved';
  let reason: string | undefined = undefined;

  // Operator / owner detection (best-effort): callers may pass metadata flags
  const isOperator =
    envelope.metadata && (envelope.metadata['isOperator'] === true || envelope.metadata['is_operator'] === true);
  const isOwner =
    envelope.metadata && (envelope.metadata['isOwner'] === true || envelope.metadata['is_owner'] === true);
  const isManager =
    envelope.metadata && (envelope.metadata['isManager'] === true || envelope.metadata['is_manager'] === true);
  const isTestGuest = shouldCreateGuestIdentity;
  const selectedSessionRole =
    typeof chatIdNum === 'number' && Number.isFinite(chatIdNum)
      ? loadAutonomousSession(chatIdNum)?.identity_role
      : undefined;

  // Telegram group chats are operational staff contexts by default.
  const isTelegramGroup = envelope.channel === 'telegram' && typeof chatIdNum === 'number' && chatIdNum < 0;

  if (isTestGuest) {
    role = 'test_guest';
    entityType = 'reservation';
    entityId = reservation?.reservationId;
    confidence = 1;
    status = 'resolved';
    reason = 'telegram_guest_test_mode';
    resolutionPath.push('role:test_guest');
  } else if (isOwner) {
    role = 'owner';
    entityType = 'unknown';
    confidence = 1;
    status = 'resolved';
    reason = 'metadata:is_owner';
    resolutionPath.push('role:owner');
  } else if (isManager) {
    role = 'manager';
    entityType = 'unknown';
    confidence = 1;
    status = 'resolved';
    reason = 'metadata:is_manager';
    resolutionPath.push('role:manager');
  } else if (
    selectedSessionRole === 'guest' ||
    selectedSessionRole === 'owner' ||
    selectedSessionRole === 'manager' ||
    selectedSessionRole === 'lead'
  ) {
    role = selectedSessionRole;
    entityType = selectedSessionRole === 'lead' ? 'lead' : 'unknown';
    confidence = 0.9;
    status = 'resolved';
    reason = 'telegram_button_selected_role';
    resolutionPath.push(`role:${selectedSessionRole}:session_selection`);
  } else if (isOperator || isTelegramGroup) {
    role = 'operator';
    entityType = 'unknown';
    confidence = 1;
    status = 'resolved';
    reason = isTelegramGroup ? 'telegram_group_chat' : 'metadata:is_operator';
    resolutionPath.push('role:operator');
  } else if (reservation && reservation.status === 'matched') {
    role = 'guest';
    entityType = 'reservation';
    entityId = reservation.reservationId;
    confidence = reservation.confidence ?? 0.9;
    status = 'resolved';
    reason = 'reservation:matched';
    resolutionPath.push('entity:reservation');
  } else if (reservation && reservation.status === 'ambiguous') {
    role = 'guest';
    entityType = 'reservation';
    confidence = reservation.confidence ?? 0.5;
    status = 'ambiguous';
    reason = 'reservation:ambiguous';
    resolutionPath.push('entity:reservation_ambiguous');
  } else if (guest) {
    role = 'guest';
    entityType = 'unknown';
    confidence = 0.8;
    status = 'resolved';
    reason = 'contact_known_guest';
    resolutionPath.push('role:guest_known_contact');
  } else {
    role = 'unknown';
    entityType = 'unknown';
    confidence = 0;
    status = 'unresolved';
    reason = 'no_identity';
    resolutionPath.push('role:unknown');
  }

  const boundReservation = reservation.status === 'matched' && Boolean(guest && guest.guestId === reservation.guestId);
  const accountId = boundReservation ? verifiedAccountId : null;
  const out: IdentityResolution = {
    ...(accountId ? { accountId } : {}),
    role,
    entityType,
    entityId,
    propertyId: boundReservation ? reservation.propertyId : undefined,
    reservationId: boundReservation ? reservation.reservationId : undefined,
    leadId: undefined,
    guestId: guest ? guest.guestId : undefined,
    confidence,
    status,
    reason,
    resolutionPath,
  };

  // Audit the identity decision (no raw message bodies)
  try {
    auditIdentityDecision({
      chat_id: (typeof chatIdNum === 'number' && Number.isFinite(chatIdNum)) ? chatIdNum : 0,
      detail: JSON.stringify({
        role: out.role,
        entityType: out.entityType,
        reservationId: out.reservationId ?? null,
        propertyId: out.propertyId ?? null,
        guestId: out.guestId ?? null,
        confidence: out.confidence,
        status: out.status,
        reason: out.reason,
        resolutionPath: out.resolutionPath ?? [],
      }),
    });
  } catch {
    // best-effort auditing
  }

  return out;
}

export default bindIdentity;
