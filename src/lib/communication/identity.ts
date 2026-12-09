/**
 * Guest Identity Resolution
 *
 * Resolves and merges identities across channels. Backed by Supabase `tg_contacts`
 * table with in-memory cache for hot-path reads.
 *
 * Resolution order:
 *   1. Telegram chatId  → tg_contacts.telegram_id
 *   2. Phone number     → tg_contacts.phone
 *   3. Email            → tg_contacts.email
 *
 * If no match is found, a new contact record is created.
 * Merging: if a new identifier is observed for an existing contact, it is added.
 *
 * DB table required: tg_contacts (see SQL migration)
 */

import { randomUUID } from 'crypto';
import { supabase } from '@/lib/supabase';
import { InboundMessageEnvelope } from './types';

export interface UnifiedGuestIdentity {
  guestId: string;
  knownEmails: string[];
  knownPhones: string[];
  /** Telegram chat IDs */
  knownChatIds: string[];
  /** VK user IDs */
  knownVkIds: string[];
  firstName?: string;
  lastName?: string;
}

export type IdentityMatchVia = 'id' | 'telegram' | 'vk' | 'phone' | 'email';

export type IdentityConflictReason =
  | 'shared_phone'
  | 'shared_email'
  | 'ambiguous_contact'
  | 'unverified_ota_ref'
  | 'corporate_phone';

export type IdentityConflictRecord = {
  at: string;
  reason: IdentityConflictReason;
  candidateGuestId?: string;
  existingGuestId?: string;
  channel?: string;
  externalRef?: string;
};

export type VerifiedIdentityEvidence = {
  telegramId?: string | null;
  vkId?: string | null;
  verifiedPhone?: string | null;
  verifiedEmail?: string | null;
  bookingDocumentMatch?: boolean;
  operatorConfirm?: boolean;
  channel?: string;
  externalRef?: string;
  guestSafeName?: string | null;
};

export type ChannelIdentityBinding = {
  guestId: string;
  channel: string;
  externalRef: string;
  verificationStatus: 'unknown' | 'unverified' | 'verified';
  conflictStatus: 'none' | 'conflict';
};

export type ChannelIdentityStore = {
  guests: Map<string, UnifiedGuestIdentity>;
  byTelegramId: Map<string, string>;
  byVkId: Map<string, string>;
  byVerifiedPhone: Map<string, string>;
  bindings: Map<string, ChannelIdentityBinding>;
  conflicts: IdentityConflictRecord[];
};

const identityConflicts: IdentityConflictRecord[] = [];

export function listIdentityConflicts(): IdentityConflictRecord[] {
  return [...identityConflicts];
}

export function createChannelIdentityStore(): ChannelIdentityStore {
  return {
    guests: new Map(),
    byTelegramId: new Map(),
    byVkId: new Map(),
    byVerifiedPhone: new Map(),
    bindings: new Map(),
    conflicts: [],
  };
}

function bindingKey(channel: string, externalRef: string): string {
  return `${channel}\0${externalRef}`;
}

export function canMergeByVerifiedEvidence(
  existing: UnifiedGuestIdentity,
  evidence: VerifiedIdentityEvidence,
): boolean {
  if (evidence.operatorConfirm === true) return true;
  if (evidence.telegramId && existing.knownChatIds.includes(evidence.telegramId)) return true;
  if (evidence.vkId && existing.knownVkIds.includes(evidence.vkId)) return true;
  const phone = evidence.verifiedPhone ? normalisePhone(evidence.verifiedPhone) : '';
  if (phone && existing.knownPhones.includes(phone) && evidence.bookingDocumentMatch === true) {
    return true;
  }
  return false;
}

function recordConflict(
  store: ChannelIdentityStore | null,
  conflict: Omit<IdentityConflictRecord, 'at'> & { at?: string },
): IdentityConflictRecord {
  const row: IdentityConflictRecord = { at: conflict.at ?? new Date().toISOString(), ...conflict };
  identityConflicts.push(row);
  store?.conflicts.push(row);
  return row;
}

export function bindVerifiedChannelIdentity(
  store: ChannelIdentityStore,
  evidence: VerifiedIdentityEvidence,
): {
  status: 'linked' | 'created' | 'conflict' | 'unverified';
  guestId?: string;
  conflict?: IdentityConflictRecord;
} {
  const channel = String(evidence.channel ?? '').trim();
  const externalRef = String(evidence.externalRef ?? '').trim();
  if (!channel || !externalRef) {
    return { status: 'unverified' };
  }

  const existingBinding = store.bindings.get(bindingKey(channel, externalRef));
  if (existingBinding?.conflictStatus === 'conflict') {
    return {
      status: 'conflict',
      guestId: existingBinding.guestId,
      conflict: store.conflicts.find((item) => item.externalRef === externalRef),
    };
  }
  if (existingBinding?.verificationStatus === 'verified') {
    return { status: 'linked', guestId: existingBinding.guestId };
  }

  const telegramHit = evidence.telegramId ? store.byTelegramId.get(evidence.telegramId) : undefined;
  const vkHit = evidence.vkId ? store.byVkId.get(evidence.vkId) : undefined;
  const corporateChannel = channel === 'corporate' || channel === 'direct_corporate';
  const phone = evidence.verifiedPhone ? normalisePhone(evidence.verifiedPhone) : '';
  const phoneHit = phone ? store.byVerifiedPhone.get(phone) : undefined;

  const hits = [...new Set([telegramHit, vkHit].filter(Boolean))] as string[];
  if (phoneHit && evidence.channel !== 'corporate' && evidence.channel !== 'direct_corporate' && evidence.bookingDocumentMatch === true && !hits.includes(phoneHit)) {
    hits.push(phoneHit);
  }

  if (hits.length > 1) {
    const conflict = recordConflict(store, {
      reason: 'ambiguous_contact',
      existingGuestId: hits[0],
      candidateGuestId: hits[1],
      channel,
      externalRef,
    });
    store.bindings.set(bindingKey(channel, externalRef), {
      guestId: hits[0],
      channel,
      externalRef,
      verificationStatus: 'unverified',
      conflictStatus: 'conflict',
    });
    return { status: 'conflict', conflict };
  }

  if (phone && phoneHit && (evidence.channel === 'corporate' || evidence.channel === 'direct_corporate'
      || evidence.bookingDocumentMatch !== true) && !hits.includes(phoneHit) && evidence.operatorConfirm !== true) {
    const conflict = recordConflict(store, {
      reason: evidence.channel === 'corporate' || evidence.channel === 'direct_corporate' ? 'corporate_phone' : 'shared_phone',
      existingGuestId: phoneHit,
      channel,
      externalRef,
    });
    store.bindings.set(bindingKey(channel, externalRef), {
      guestId: phoneHit,
      channel,
      externalRef,
      verificationStatus: 'unverified',
      conflictStatus: 'conflict',
    });
    return { status: 'conflict', conflict };
  }

  const email = evidence.verifiedEmail ? evidence.verifiedEmail.toLowerCase() : '';
  if (email && !evidence.operatorConfirm && !evidence.telegramId && evidence.bookingDocumentMatch !== true) {
    const emailOwner = [...store.guests.values()].find((guest) => guest.knownEmails.includes(email));
    if (emailOwner) {
      const conflict = recordConflict(store, {
        reason: 'shared_email',
        existingGuestId: emailOwner.guestId,
        channel,
        externalRef,
      });
      store.bindings.set(bindingKey(channel, externalRef), {
        guestId: emailOwner.guestId,
        channel,
        externalRef,
        verificationStatus: 'unverified',
        conflictStatus: 'conflict',
      });
      return { status: 'conflict', conflict };
    }
  }

  const verified = Boolean(
    evidence.operatorConfirm
    || evidence.telegramId
    || (!corporateChannel && phone && evidence.bookingDocumentMatch === true),
  );
  if (!verified) {
    store.bindings.set(bindingKey(channel, externalRef), {
      guestId: '',
      channel,
      externalRef,
      verificationStatus: 'unverified',
      conflictStatus: 'none',
    });
    return { status: 'unverified' };
  }

  const guestId = hits[0] ?? `guest_${randomUUID().slice(0, 8)}`;
  const existing = store.guests.get(guestId) ?? {
    guestId,
    knownEmails: [],
    knownPhones: [],
    knownChatIds: [],
    knownVkIds: [],
    firstName: evidence.guestSafeName ?? undefined,
  };
  if (evidence.telegramId && !existing.knownChatIds.includes(evidence.telegramId)) {
    existing.knownChatIds.push(evidence.telegramId);
    store.byTelegramId.set(evidence.telegramId, guestId);
  }
  if (evidence.vkId && !existing.knownVkIds.includes(evidence.vkId)) {
    existing.knownVkIds.push(evidence.vkId);
    store.byVkId.set(evidence.vkId, guestId);
  }
  if (!corporateChannel && phone && evidence.bookingDocumentMatch === true && !existing.knownPhones.includes(phone)) {
    existing.knownPhones.push(phone);
    store.byVerifiedPhone.set(phone, guestId);
  }
  if (email && evidence.bookingDocumentMatch === true && !existing.knownEmails.includes(email)) {
    existing.knownEmails.push(email);
  }
  store.guests.set(guestId, existing);
  store.bindings.set(bindingKey(channel, externalRef), {
    guestId,
    channel,
    externalRef,
    verificationStatus: 'verified',
    conflictStatus: 'none',
  });
  return { status: hits[0] ? 'linked' : 'created', guestId };
}

// ─── In-Memory Cache (keyed by guestId) ──────────────────────────────────────

const identityCache = new Map<string, UnifiedGuestIdentity>();

/** Additional lookup indexes so we don't scan the whole cache. */
const byTelegramId = new Map<string, string>(); // telegramId → guestId
const byVkId       = new Map<string, string>(); // vkUserId → guestId
const byPhone      = new Map<string, string>(); // normalised phone → guestId
const byEmail      = new Map<string, string>(); // lower email → guestId

// ─── Public API ───────────────────────────────────────────────────────────────

function isStrongIdentityVia(via: IdentityMatchVia | null): boolean {
  return via === 'id' || via === 'telegram' || via === 'vk';
}

export async function resolveGuestIdentity(
  envelope: InboundMessageEnvelope,
): Promise<UnifiedGuestIdentity | null> {
  const cached = lookupInCache(envelope);
  if (cached && isStrongIdentityVia(cached.via)) return cached.identity;
  const durable = await resolveFromDB(envelope);
  if (durable && isStrongIdentityVia(durable.via)) return durable.identity;
  return null;
}

export async function createOrMergeIdentity(
  envelope: InboundMessageEnvelope,
  existingId?: string,
): Promise<UnifiedGuestIdentity> {
  // Fast-path: if existingId provided and cached, merge in-place
  if (existingId) {
    const cached = identityCache.get(existingId);
    if (cached) return mergeAndPersist(cached, envelope);
    const durableById = await resolveFromDBByGuestId(existingId);
    if (durableById) return mergeAndPersist(durableById, envelope);
  }

  const cached = lookupInCache(envelope);
  if (cached && isStrongIdentityVia(cached.via)) return mergeAndPersist(cached.identity, envelope);
  if (cached && (cached.via === 'phone' || cached.via === 'email')) {
    recordConflict(null, {
      reason: cached.via === 'phone' ? 'shared_phone' : 'shared_email',
      existingGuestId: cached.identity.guestId,
      channel: envelope.channel,
      externalRef: envelope.externalUserId,
    });
  }

  const durable = await resolveFromDB(envelope);
  if (durable && isStrongIdentityVia(durable.via)) return mergeAndPersist(durable.identity, envelope);
  if (durable && (durable.via === 'phone' || durable.via === 'email')) {
    recordConflict(null, {
      reason: durable.via === 'phone' ? 'shared_phone' : 'shared_email',
      existingGuestId: durable.identity.guestId,
      channel: envelope.channel,
      externalRef: envelope.externalUserId,
    });
  }

  // Create new contact
  const guestId = existingId ?? `guest_${randomUUID().slice(0, 8)}`;
  const identity: UnifiedGuestIdentity = {
    guestId,
    knownEmails:  [],
    knownPhones:  [],
    knownChatIds: [],
    knownVkIds:   [],
  };

  const merged = mergeLocalFields(identity, envelope);

  // Persist first, then read by the channel identifier. The read-after-write
  // also converges concurrent creates onto the row protected by the unique
  // telegram_id constraint instead of leaving a process-local phantom guestId.
  await persistContact(merged, envelope);
  if (existingId) {
    const durableById = await resolveFromDBByGuestId(existingId);
    if (durableById) return durableById;
  }
  const durableAfterWrite = await resolveFromDB(envelope);
  if (durableAfterWrite && isStrongIdentityVia(durableAfterWrite.via)) return durableAfterWrite.identity;
  if (durableAfterWrite && durableAfterWrite.identity.guestId === merged.guestId) {
    return durableAfterWrite.identity;
  }

  // DB outages remain best-effort for the current process. Guest memory has a
  // tg_contacts FK, so no durable memory can be created from this fallback.
  setInCache(merged);
  return merged;
}

// ─── Resolution Helpers ───────────────────────────────────────────────────────

function lookupInCache(
  envelope: InboundMessageEnvelope,
): { identity: UnifiedGuestIdentity; via: IdentityMatchVia } | null {
  // VK: look up by externalUserId (vk_<userId>) before falling through to chatId
  if (envelope.channel === 'vk' && envelope.externalUserId) {
    const guestId = byVkId.get(envelope.externalUserId);
    const identity = guestId ? identityCache.get(guestId) ?? null : null;
    if (identity) return { identity, via: 'vk' };
  }
  if (envelope.chatId && envelope.channel === 'telegram') {
    const guestId = byTelegramId.get(envelope.chatId);
    const identity = guestId ? identityCache.get(guestId) ?? null : null;
    if (identity) return { identity, via: 'telegram' };
  }
  if (envelope.phoneNumber) {
    const guestId = byPhone.get(normalisePhone(envelope.phoneNumber));
    const identity = guestId ? identityCache.get(guestId) ?? null : null;
    if (identity) return { identity, via: 'phone' };
  }
  if (envelope.email) {
    const guestId = byEmail.get(envelope.email.toLowerCase());
    const identity = guestId ? identityCache.get(guestId) ?? null : null;
    if (identity) return { identity, via: 'email' };
  }
  return null;
}

async function resolveFromDB(
  envelope: InboundMessageEnvelope,
): Promise<{ identity: UnifiedGuestIdentity; via: IdentityMatchVia } | null> {
  if (process.env.TELEGRAM_DRY_RUN === '1') return null;
  try {
    // VK: look up by vk_id column (added in migration 20260410000001)
    if (envelope.channel === 'vk' && envelope.externalUserId) {
      const { data } = await supabase
        .from('tg_contacts')
        .select('*')
        .eq('vk_id', envelope.externalUserId)
        .maybeSingle();
      if (data) return { identity: cacheAndReturn(data), via: 'vk' };
    }

    // Telegram / generic chatId
    if (envelope.chatId && envelope.channel === 'telegram') {
      const { data } = await supabase
        .from('tg_contacts')
        .select('*')
        .eq('telegram_id', envelope.chatId)
        .maybeSingle();
      if (data) return { identity: cacheAndReturn(data), via: 'telegram' };
    }

    if (envelope.phoneNumber) {
      const { data } = await supabase
        .from('tg_contacts')
        .select('*')
        .eq('phone', normalisePhone(envelope.phoneNumber))
        .maybeSingle();
      if (data) return { identity: cacheAndReturn(data), via: 'phone' };
    }
    if (envelope.email) {
      const { data } = await supabase
        .from('tg_contacts')
        .select('*')
        .eq('email', envelope.email.toLowerCase())
        .maybeSingle();
      if (data) return { identity: cacheAndReturn(data), via: 'email' };
    }
  } catch {
    // DB unavailable — proceed without identity
  }

  return null;
}

async function resolveFromDBByGuestId(guestId: string): Promise<UnifiedGuestIdentity | null> {
  if (process.env.TELEGRAM_DRY_RUN === '1') return null;
  try {
    const { data } = await supabase
      .from('tg_contacts')
      .select('*')
      .eq('id', guestId)
      .maybeSingle();
    return data ? cacheAndReturn(data) : null;
  } catch {
    return null;
  }
}

// ─── Persistence ──────────────────────────────────────────────────────────────

async function persistContact(
  identity: UnifiedGuestIdentity,
  envelope: InboundMessageEnvelope,
): Promise<void> {
  if (process.env.TELEGRAM_DRY_RUN === '1') return;
  try {
    const record: Record<string, unknown> = {
      id:         identity.guestId,
      phone:      envelope.phoneNumber ? normalisePhone(envelope.phoneNumber) : null,
      email:      envelope.email ? envelope.email.toLowerCase() : null,
      first_name: identity.firstName ?? null,
      last_name:  identity.lastName ?? null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (envelope.channel === 'vk') {
      record.vk_id = envelope.externalUserId ?? null;
    } else if (envelope.channel === 'telegram') {
      record.telegram_id = envelope.chatId ?? null;
    }
    const { error } = await supabase.from('tg_contacts').upsert(record, { onConflict: 'id', ignoreDuplicates: false });
    if (error) {
      console.warn('[Identity] Failed to persist contact:', error.message ?? error);
    }
  } catch (err) {
    console.warn('[Identity] Failed to persist contact:', err);
  }
}

async function mergeAndPersist(
  identity: UnifiedGuestIdentity,
  envelope: InboundMessageEnvelope,
): Promise<UnifiedGuestIdentity> {
  const merged = mergeLocalFields(identity, envelope);
  setInCache(merged);

  // Update Supabase with any newly-seen identifiers (best-effort)
  if (process.env.TELEGRAM_DRY_RUN === '1') return merged;
  try {
    const patch: Record<string, string | null> = { updated_at: new Date().toISOString() };
    if (envelope.channel === 'vk') {
      if (envelope.externalUserId && !identity.knownChatIds.includes(envelope.externalUserId)) {
        patch.vk_id = envelope.externalUserId;
      }
    } else if (envelope.channel === 'telegram' && envelope.chatId && !identity.knownChatIds.includes(envelope.chatId)) {
      patch.telegram_id = envelope.chatId;
    }
    if (envelope.phoneNumber && !identity.knownPhones.includes(normalisePhone(envelope.phoneNumber))) {
      patch.phone = normalisePhone(envelope.phoneNumber);
    }
    if (envelope.email && !identity.knownEmails.includes(envelope.email.toLowerCase())) {
      patch.email = envelope.email.toLowerCase();
    }
    if (Object.keys(patch).length > 1) {
      await supabase.from('tg_contacts').update(patch).eq('id', identity.guestId);
    }
  } catch {
    // Best-effort
  }

  return merged;
}

// ─── Cache Helpers ────────────────────────────────────────────────────────────

function setInCache(identity: UnifiedGuestIdentity): void {
  identityCache.set(identity.guestId, identity);
  identity.knownChatIds.forEach(id => byTelegramId.set(id, identity.guestId));
  identity.knownVkIds.forEach(id => byVkId.set(id, identity.guestId));
  identity.knownPhones.forEach(p => byPhone.set(p, identity.guestId));
  identity.knownEmails.forEach(e => byEmail.set(e, identity.guestId));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cacheAndReturn(row: any): UnifiedGuestIdentity {
  const identity: UnifiedGuestIdentity = {
    guestId:      row.id,
    knownChatIds: row.telegram_id ? [String(row.telegram_id)] : [],
    knownVkIds:   row.vk_id ? [String(row.vk_id)] : [],
    knownPhones:  row.phone ? [row.phone] : [],
    knownEmails:  row.email ? [row.email] : [],
    firstName:    row.first_name ?? undefined,
    lastName:     row.last_name ?? undefined,
  };
  setInCache(identity);
  return identity;
}

function mergeLocalFields(
  identity: UnifiedGuestIdentity,
  envelope: InboundMessageEnvelope,
): UnifiedGuestIdentity {
  const knownChatIds = [...(identity.knownChatIds ?? [])];
  const knownVkIds   = [...(identity.knownVkIds ?? [])];
  const knownPhones  = [...identity.knownPhones];
  const knownEmails  = [...identity.knownEmails];

  if (envelope.channel === 'vk' && envelope.externalUserId) {
    if (!knownVkIds.includes(envelope.externalUserId)) knownVkIds.push(envelope.externalUserId);
  } else if (envelope.channel === 'telegram' && envelope.chatId && !knownChatIds.includes(envelope.chatId)) {
    knownChatIds.push(envelope.chatId);
  }
  if (envelope.phoneNumber) {
    const norm = normalisePhone(envelope.phoneNumber);
    if (!knownPhones.includes(norm)) knownPhones.push(norm);
  }
  if (envelope.email) {
    const lower = envelope.email.toLowerCase();
    if (!knownEmails.includes(lower)) knownEmails.push(lower);
  }

  return { ...identity, knownChatIds, knownVkIds, knownPhones, knownEmails };
}

function normalisePhone(phone: string): string {
  // Strip non-digit characters except leading +
  return phone.replace(/[^\d+]/g, '');
}

/** Drop in-memory identity indexes for a Telegram chat id (acceptance/admin tooling). */
export function evictIdentityCacheForTelegramChatId(chatId: string): boolean {
  const guestId = byTelegramId.get(chatId);
  if (!guestId) return false;
  const identity = identityCache.get(guestId);
  identityCache.delete(guestId);
  byTelegramId.delete(chatId);
  if (!identity) return true;
  for (const id of identity.knownChatIds) byTelegramId.delete(id);
  for (const id of identity.knownVkIds) byVkId.delete(id);
  for (const p of identity.knownPhones) byPhone.delete(p);
  for (const e of identity.knownEmails) byEmail.delete(e);
  return true;
}

/** @internal tests only */
export function __resetIdentityCacheForTests(): void {
  identityCache.clear();
  byTelegramId.clear();
  byVkId.clear();
  byPhone.clear();
  byEmail.clear();
  identityConflicts.length = 0;
}
