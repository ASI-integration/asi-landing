import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { resolveGuestMemoryAccountId } from './guest-long-term-memory';
import { sha256Base64Url } from './reliability';
import { checkAndMarkKey } from './idempotency';
import { getChannelAdapter } from './channels';
import { auditDuplicateOutboundPrevented, auditError } from './audit';
import { recoverConversationSessionToActive } from './conversation-session-engine';
import { SessionStatus, transitionSessionStatus } from './session-status';
import type { CommunicationChannel, Message, Role } from './types';

export type EscalationReviewStatus =
  | 'pending'
  | 'acknowledged'
  | 'approved'
  | 'replied'
  | 'closed';

export type EscalationReview = {
  reviewId: string;
  /** Canonical tenant owner. Null means legacy/unresolved and must never be exposed through operator APIs. */
  accountId: string | null;
  sessionId: string;
  channel: CommunicationChannel;
  /**
   * Outbound routing target for the channel adapter (e.g. Telegram chat id as string).
   * This is intentionally stored because operator replies must not depend on the
   * original inbound event being available.
   */
  targetId: string;
  actorId?: string;
  role?: Role;
  reservationId?: string;
  propertyId?: string;
  leadId?: string;
  escalationReason: string;
  confidence?: number;
  /**
   * Optional origin metadata (e.g. voice handoff payload).
   * Stored for operator context and future bridging, never required by UI.
   */
  source?: Record<string, unknown>;
  latestMessages: Array<{
    direction: 'inbound' | 'outbound';
    content: string;
    createdAt: string;
  }>;
  suggestedReply?: string;
  /** Proof of a completed adapter call, persisted before any automation release. */
  lastSuccessfulReplyKey?: string;
  detail?: string;
  status: EscalationReviewStatus;
  resolution?: {
    operatorId: string;
    reason: string;
    approvedAnswer?: string;
    resolvedAt: string;
  };
  createdAt: string;
  updatedAt: string;
};

export type OperatorAuditEvent =
  | { type: 'review_created'; reviewId: string; sessionId: string; detail?: string; ts: string }
  | { type: 'review_acknowledged'; reviewId: string; operatorId: string; ts: string }
  | { type: 'review_approved'; reviewId: string; operatorId: string; ts: string }
  | { type: 'review_closed'; reviewId: string; operatorId: string; ts: string }
  | { type: 'operator_reply_sent'; reviewId: string; operatorId: string; outboundKey: string; ts: string }
  | { type: 'operator_reply_duplicate_prevented'; reviewId: string; operatorId: string; outboundKey: string; ts: string }
  | { type: 'operator_reply_send_failed'; reviewId: string; operatorId: string; error: string; ts: string };

const isTest = process.env.NODE_ENV === 'test';
function defaultStateDir(): string {
  // Never default to /tmp in production-like environments — it is not reliably persistent.
  // Prefer a project-local directory (works with PM2 + artifact deployments).
  const env =
    process.env.COMM_STATE_DIR ??
    process.env.CONVERSATION_SESSION_DIR ??
    process.env.SESSION_STORE_DIR ??
    process.env.STATE_DIR;
  if (env && String(env).trim()) return String(env);
  return path.join(process.cwd(), '.asi-comm-state');
}

const BASE_DIR = defaultStateDir();
const REVIEWS_PATH = path.join(BASE_DIR, 'asi-comm-escalation-reviews.json');
const AUDIT_PATH = path.join(BASE_DIR, 'asi-comm-escalation-reviews-audit.jsonl');

type StoreShape = {
  reviewsById: Record<string, EscalationReview>;
  activeReviewIdBySessionId: Record<string, string>;
};

let loaded = false;
let cache: StoreShape = { reviewsById: {}, activeReviewIdBySessionId: {} };
let storeHealth: { healthy: boolean; error?: string } = { healthy: true };

function markStoreUnhealthy(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  storeHealth = { healthy: false, error: message.slice(0, 240) };
  throw new Error('operator_review_store_unhealthy');
}

function assertStoreHealthy(): void {
  if (!storeHealth.healthy) throw new Error('operator_review_store_unhealthy');
}

export function isEscalationReviewStoreHealthy(): boolean {
  return storeHealth.healthy;
}

function nowIso(): string {
  return new Date().toISOString();
}

function safeMkdirp(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // best-effort
  }
}

function loadOnce(): void {
  if (loaded || isTest) {
    loaded = true;
    assertStoreHealthy();
    return;
  }
  loaded = true;
  safeMkdirp(BASE_DIR);
  try {
    // existsSync can hide permission errors as 'missing'; read directly instead.
    const raw = fs.readFileSync(REVIEWS_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as StoreShape;
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value);
    if (!isRecord(parsed) || !isRecord(parsed.reviewsById) || !isRecord(parsed.activeReviewIdBySessionId)) {
      throw new Error('invalid_review_store');
    }
    for (const [id, review] of Object.entries(parsed.reviewsById)) {
      if (!isRecord(review) || review.reviewId !== id || typeof review.sessionId !== 'string' ||
          !['pending', 'acknowledged', 'approved', 'replied', 'closed'].includes(review.status) ||
          typeof review.targetId !== 'string' ||
          (review.accountId != null && (typeof review.accountId !== 'string' || !review.accountId.trim())) ||
          (review.status !== 'closed' && parsed.activeReviewIdBySessionId[review.sessionId] !== id)) {
        throw new Error('invalid_review_record');
      }
    }
    for (const [sessionId, id] of Object.entries(parsed.activeReviewIdBySessionId)) {
      const review = parsed.reviewsById[id];
      if (typeof id !== 'string' || !review || review.sessionId !== sessionId || review.status === 'closed') {
        throw new Error('invalid_active_review_index');
      }
    }
    cache = parsed;
    storeHealth = { healthy: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    markStoreUnhealthy(error);
  }
}

function persist(): void {
  assertStoreHealthy();
  if (isTest) return;
  safeMkdirp(BASE_DIR);
  try {
    const temporaryPath = REVIEWS_PATH + '.pending';
    fs.writeFileSync(temporaryPath, JSON.stringify(cache), 'utf-8');
    fs.renameSync(temporaryPath, REVIEWS_PATH);
  } catch (error) {
    markStoreUnhealthy(error);
  }
}

function appendAuditLine(e: OperatorAuditEvent): void {
  // Always emit a structured audit line to stdout (works with PM2 logs).
  // Keep payload intentionally small (no full raw message bodies).
  try {
    console.log(JSON.stringify({ operator_review_audit: e }));
  } catch {
    // ignore
  }
  if (isTest) return;
  safeMkdirp(BASE_DIR);
  try {
    fs.appendFileSync(AUDIT_PATH, JSON.stringify(e) + '\n', 'utf-8');
  } catch {
    // best-effort
  }
}

function summariseMessages(messages: Message[] | undefined): EscalationReview['latestMessages'] {
  const last = Array.isArray(messages) ? messages.slice(-8) : [];
  return last.map(m => ({
    direction: m.direction === 'inbound' ? 'inbound' : 'outbound',
    content: String(m.content ?? '').slice(0, 800),
    createdAt: m.createdAt,
  }));
}

export function getActiveEscalationReviewIdForSession(sessionId: string): string | null {
  loadOnce();
  return cache.activeReviewIdBySessionId[sessionId] ?? null;
}

export function getReviewsBySessionId(sessionId: string): EscalationReview[] {
  loadOnce();
  return Object.values(cache.reviewsById).filter(r => r.sessionId === sessionId);
}

export function getReviewsBySessionIdForAccount(sessionId: string, accountId: string): EscalationReview[] {
  return getReviewsBySessionId(sessionId).filter((review) => review.accountId === accountId);
}

/**
 * Test/admin escape hatch: force-close the active review for a session (if any).
 *
 * This should only be called from guarded code paths (allowlist / non-prod).
 * It intentionally does NOT attempt to send any outbound operator message.
 */
export function forceCloseActiveReviewForSession(params: {
  sessionId: string;
  operatorId: string;
  reason: string;
  approvedAnswer?: string;
  expectedReviewId?: string;
}): { closedReviewId: string | null } {
  loadOnce();
  const reviewId = cache.activeReviewIdBySessionId[params.sessionId] ?? null;
  if (params.expectedReviewId && reviewId && reviewId !== params.expectedReviewId) {
    throw new Error('review_session_mismatch');
  }
  if (!reviewId) return { closedReviewId: null };

  try {
    const cur = cache.reviewsById[reviewId];
    if (!cur) {
      delete cache.activeReviewIdBySessionId[params.sessionId];
      persist();
      return { closedReviewId: null };
    }
    const resolvedAt = nowIso();
    const approvedAnswer = String(params.approvedAnswer ?? '').trim().slice(0, 800);
    const updated: EscalationReview = {
      ...cur,
      status: 'closed',
      resolution: {
        operatorId: params.operatorId,
        reason: params.reason.slice(0, 200),
        ...(approvedAnswer ? { approvedAnswer } : {}),
        resolvedAt,
      },
      updatedAt: resolvedAt,
    };
    cache.reviewsById[reviewId] = updated;
    if (cache.activeReviewIdBySessionId[updated.sessionId] === reviewId) {
      delete cache.activeReviewIdBySessionId[updated.sessionId];
    }
    persist();
    appendAuditLine({
      type: 'review_closed',
      reviewId,
      operatorId: params.operatorId,
      ts: nowIso(),
    });
  } catch (error) {
    markStoreUnhealthy(error);
  }

  // Best-effort: let automation resume for next turn (same behavior as closeEscalationReview).
  try {
    const closed = cache.reviewsById[reviewId];
    if (closed?.actorId) {
      recoverConversationSessionToActive({
        channel: closed.channel,
        actorId: closed.actorId,
        reason: `force_close_review ${params.reason}`,
      });
    }
    const chatId = Number(closed?.targetId);
    if (Number.isFinite(chatId)) {
      transitionSessionStatus(chatId, SessionStatus.Active).catch(() => {});
    }
  } catch {
    // ignore
  }

  return { closedReviewId: reviewId };
}

export function getEscalationReview(reviewId: string): EscalationReview | null {
  loadOnce();
  return cache.reviewsById[reviewId] ?? null;
}

export function getEscalationReviewForAccount(reviewId: string, accountId: string): EscalationReview | null {
  const review = getEscalationReview(reviewId);
  if (!review?.accountId || review.accountId !== accountId) return null;
  return review;
}

export function listEscalationReviews(params?: {
  status?: EscalationReviewStatus;
  limit?: number;
}): EscalationReview[] {
  loadOnce();
  const all = Object.values(cache.reviewsById).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const filtered = params?.status ? all.filter(r => r.status === params.status) : all;
  const limit = params?.limit && params.limit > 0 ? params.limit : 200;
  return filtered.slice(0, limit);
}

export function listEscalationReviewsForAccount(accountId: string, params?: {
  status?: EscalationReviewStatus;
  limit?: number;
}): EscalationReview[] {
  return listEscalationReviews(params).filter((review) => review.accountId === accountId);
}

export async function resolveEscalationReviewAccountId(input: {
  propertyId?: string | null;
  reservationId?: string | null;
  reservationSource?: 'telegram';
  guestId?: string | null;
}): Promise<string | null> {
  if (input.reservationSource === 'telegram') {
    if (!input.propertyId || !input.reservationId || !input.guestId) return null;
    const accountId = await resolveGuestMemoryAccountId({propertyId:input.propertyId});
    if (!accountId) return null;
    return resolveGuestMemoryAccountId({...input,accountId});
  }
  return resolveGuestMemoryAccountId(input);
}

export function createOrUpdateEscalationReview(input: {
  accountId?: string | null;
  sessionId: string;
  channel: CommunicationChannel;
  targetId: string;
  actorId?: string;
  role?: Role;
  reservationId?: string;
  propertyId?: string;
  leadId?: string;
  escalationReason: string;
  confidence?: number;
  source?: Record<string, unknown>;
  latestMessages?: Message[];
  suggestedReply?: string;
  detail?: string;
}): EscalationReview {
  loadOnce();
  const existingId = cache.activeReviewIdBySessionId[input.sessionId];
  const existing = existingId ? cache.reviewsById[existingId] : undefined;

  const ts = nowIso();
  const requestedAccountId = typeof input.accountId === 'string' && input.accountId.trim() ? input.accountId.trim() : null;
  if (existing && (existing.accountId ?? null) !== requestedAccountId) {
    throw new Error('review_account_mismatch');
  }
  const accountId = existing?.accountId ?? requestedAccountId;
  const review: EscalationReview = existing
    ? {
        ...existing,
        accountId,
        // Keep earliest createdAt; update evidence and reason
        escalationReason: input.escalationReason || existing.escalationReason,
        confidence: input.confidence ?? existing.confidence,
        reservationId: input.reservationId ?? existing.reservationId,
        propertyId: input.propertyId ?? existing.propertyId,
        leadId: input.leadId ?? existing.leadId,
        source: input.source ?? existing.source,
        latestMessages: input.latestMessages ? summariseMessages(input.latestMessages) : existing.latestMessages,
        suggestedReply: input.suggestedReply ?? existing.suggestedReply,
        detail: input.detail ?? existing.detail,
        updatedAt: ts,
      }
    : {
        reviewId: randomUUID(),
        accountId,
        sessionId: input.sessionId,
        channel: input.channel,
        targetId: input.targetId,
        actorId: input.actorId,
        role: input.role,
        reservationId: input.reservationId,
        propertyId: input.propertyId,
        leadId: input.leadId,
        escalationReason: input.escalationReason,
        confidence: input.confidence,
        source: input.source,
        latestMessages: summariseMessages(input.latestMessages),
        suggestedReply: input.suggestedReply,
        detail: input.detail,
        status: 'pending',
        createdAt: ts,
        updatedAt: ts,
      };

  cache.reviewsById[review.reviewId] = review;
  if (review.status !== 'closed') {
    cache.activeReviewIdBySessionId[input.sessionId] = review.reviewId;
  }
  persist();

  appendAuditLine({
    type: 'review_created',
    reviewId: review.reviewId,
    sessionId: review.sessionId,
    detail: input.detail,
    ts,
  });

  return review;
}

export async function createOrUpdateEscalationReviewBound(
  input: Parameters<typeof createOrUpdateEscalationReview>[0],
): Promise<EscalationReview> {
  const accountId = await resolveEscalationReviewAccountId({
    propertyId: input.propertyId,
    reservationId: input.reservationId,
  });
  return createOrUpdateEscalationReview({ ...input, accountId });
}

function assertActiveReviewMatches(review: EscalationReview): void {
  const activeId = cache.activeReviewIdBySessionId[review.sessionId];
  if (activeId && activeId !== review.reviewId) throw new Error('review_session_mismatch');
}

function updateStatus(reviewId: string, next: EscalationReviewStatus): EscalationReview {
  loadOnce();
  const cur = cache.reviewsById[reviewId];
  if (!cur) throw new Error('review_not_found');
  assertActiveReviewMatches(cur);
  if (cur.status === 'closed') return cur;
  const updated: EscalationReview = { ...cur, status: next, updatedAt: nowIso() };
  cache.reviewsById[reviewId] = updated;
  if (next === 'closed') {
    if (cache.activeReviewIdBySessionId[updated.sessionId] === reviewId) {
      delete cache.activeReviewIdBySessionId[updated.sessionId];
    }
  } else {
    cache.activeReviewIdBySessionId[updated.sessionId] = reviewId;
  }
  persist();
  return updated;
}

export function acknowledgeEscalationReview(reviewId: string, operatorId: string): EscalationReview {
  const updated = updateStatus(reviewId, 'acknowledged');
  appendAuditLine({ type: 'review_acknowledged', reviewId, operatorId, ts: nowIso() });
  return updated;
}

export function approveEscalationReview(reviewId: string, operatorId: string): EscalationReview {
  const updated = updateStatus(reviewId, 'approved');
  appendAuditLine({ type: 'review_approved', reviewId, operatorId, ts: nowIso() });
  return updated;
}

export function closeEscalationReview(reviewId: string, operatorId: string): EscalationReview {
  const updated = updateStatus(reviewId, 'closed');
  updated.resolution = {
    operatorId,
    reason: 'operator_closed_review',
    resolvedAt: nowIso(),
  };
  cache.reviewsById[reviewId] = updated;
  persist();
  appendAuditLine({ type: 'review_closed', reviewId, operatorId, ts: nowIso() });
  // Best-effort: let automation resume.
  if (updated.actorId) {
    recoverConversationSessionToActive({
      channel: updated.channel,
      actorId: updated.actorId,
      reason: `operator_closed_review reviewId=${updated.reviewId}`,
    });
  }
  const chatId = Number(updated.targetId);
  if (Number.isFinite(chatId)) {
    transitionSessionStatus(chatId, SessionStatus.Active).catch(() => {});
  }
  return updated;
}

export async function sendOperatorReply(input: {
  reviewId: string;
  operatorId: string;
  replyText: string;
  resumeAutomation?: boolean;
}): Promise<{ ok: boolean; review: EscalationReview | null; duplicatePrevented?: boolean; error?: string }> {
  loadOnce();
  const review = cache.reviewsById[input.reviewId];
  if (!review) return { ok: false, review: null, error: 'review_not_found' };
  assertActiveReviewMatches(review);
  if (!input.replyText || !String(input.replyText).trim()) return { ok: false, review, error: 'reply_required' };

  const adapter = getChannelAdapter(review.channel);
  const outboundKey = sha256Base64Url(
    ['operator', review.reviewId, review.channel, review.targetId, String(input.replyText)].join('|'),
  );

  if (checkAndMarkKey({ scope: 'outbound', key: outboundKey, meta: { reviewId: review.reviewId, operatorId: input.operatorId } })) {
    if (review.lastSuccessfulReplyKey !== outboundKey) {
      return { ok: false, review, duplicatePrevented: true, error: 'operator_reply_delivery_unconfirmed' };
    }
    const chatId = Number(review.targetId);
    if (Number.isFinite(chatId)) {
      auditDuplicateOutboundPrevented({
        chat_id: chatId,
        detail: `operator_outbound_duplicate_prevented key=${outboundKey} reviewId=${review.reviewId}`,
      });
    }
    appendAuditLine({
      type: 'operator_reply_duplicate_prevented',
      reviewId: review.reviewId,
      operatorId: input.operatorId,
      outboundKey,
      ts: nowIso(),
    });
    return { ok: true, review, duplicatePrevented: true };
  }

  try {
    const sent = await adapter.sendMessage(review.targetId, input.replyText);
    if (!sent) {
      appendAuditLine({
        type: 'operator_reply_send_failed',
        reviewId: review.reviewId,
        operatorId: input.operatorId,
        error: 'adapter_failed_to_send',
        ts: nowIso(),
      });
      return { ok: false, review, error: 'send_failed' };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    auditError({ detail: `operator_reply_send_failed reviewId=${review.reviewId} err=${msg}` });
    appendAuditLine({
      type: 'operator_reply_send_failed',
      reviewId: review.reviewId,
      operatorId: input.operatorId,
      error: msg,
      ts: nowIso(),
    });
    return { ok: false, review, error: msg };
  }

  // The adapter awaited external IO: recheck state before mutating/releasing it.
  assertStoreHealthy();
  assertActiveReviewMatches(review);
  // Update review status to replied and persist the reply draft as suggestedReply snapshot.
  const updated = {
    ...review,
    status: 'replied' as const,
    lastSuccessfulReplyKey: outboundKey,
    suggestedReply: input.replyText,
    updatedAt: nowIso(),
  };
  cache.reviewsById[review.reviewId] = updated;
  cache.activeReviewIdBySessionId[review.sessionId] = review.reviewId;
  persist();

  appendAuditLine({
    type: 'operator_reply_sent',
    reviewId: review.reviewId,
    operatorId: input.operatorId,
    outboundKey,
    ts: nowIso(),
  });

  // Best-effort: allow automation to resume after a human reply.
  if (input.resumeAutomation !== false && updated.actorId) {
    recoverConversationSessionToActive({
      channel: updated.channel,
      actorId: updated.actorId,
      reason: `operator_replied reviewId=${updated.reviewId}`,
    });
  }
  const chatId = Number(updated.targetId);
  if (input.resumeAutomation !== false && Number.isFinite(chatId)) {
    transitionSessionStatus(chatId, SessionStatus.Active).catch(() => {});
  }

  return { ok: true, review: updated };
}

/** @internal tests only */
export function __resetEscalationReviewStoreForTests(): void {
  loaded = true;
  cache = { reviewsById: {}, activeReviewIdBySessionId: {} };
  storeHealth = { healthy: true };
}

/** @internal tests only */
export function __setEscalationReviewStoreHealthForTests(healthy: boolean): void {
  storeHealth = healthy ? { healthy: true } : { healthy: false, error: 'test_corruption' };
}

