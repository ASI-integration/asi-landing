/**
 * Operational Session Status — canonical state machine for guest conversations.
 *
 * Status lifecycle:
 *   inquiry → active → payment_pending → paid → booking_confirmed
 *                 ↓              ↓         ↓
 *           operator_review_required (any point, escalation triggered)
 *                 ↓
 *           cancelled | expired
 *
 * Architecture:
 *   - In-memory Map is the fast primary store (synchronous reads/writes).
 *   - Supabase tg_conversation_sessions.status is the durable secondary store
 *     (best-effort, fire-and-forget — does NOT throw on failure).
 *   - The column `status` and `status_updated_at` must be present in
 *     tg_conversation_sessions; if missing, Supabase writes silently fail
 *     and the in-memory store remains authoritative.
 *
 * Migration (run once in Supabase SQL editor):
 *   ALTER TABLE tg_conversation_sessions
 *     ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'inquiry',
 *     ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ;
 */

import { supabase } from '@/lib/supabase';
import { runInBackground } from './background';

// ─── Status Values ───────────────────────────────────────────────────────────

export const SessionStatus = {
  /** First contact, no message processed yet. */
  Inquiry:                'inquiry',
  /** At least one message has been processed by the orchestrator. */
  Active:                 'active',
  /** Payment URL sent to guest, awaiting payment. */
  PaymentPending:         'payment_pending',
  /** Payment webhook confirmed as succeeded. */
  Paid:                   'paid',
  /** Reservation confirmed downstream (post-paid; future hook point). */
  BookingConfirmed:       'booking_confirmed',
  /** Payment cancelled by provider or guest. */
  Cancelled:              'cancelled',
  /** Payment window elapsed without a succeeded event. */
  Expired:                'expired',
  /** Escalation triggered; waiting for human operator. */
  OperatorReviewRequired: 'operator_review_required',
} as const;

export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus];

// ─── Transition Table ────────────────────────────────────────────────────────

const ALLOWED: Record<SessionStatus, SessionStatus[]> = {
  inquiry:                  ['active', 'operator_review_required'],
  active:                   ['payment_pending', 'operator_review_required'],
  payment_pending:          ['paid', 'cancelled', 'expired', 'operator_review_required'],
  paid:                     ['booking_confirmed', 'operator_review_required'],
  booking_confirmed:        ['cancelled'],
  cancelled:                [],
  expired:                  ['active', 'paid', 'cancelled'],
  operator_review_required: ['active'],
};

// ─── In-Memory Store ─────────────────────────────────────────────────────────

interface SessionEntry {
  status: SessionStatus;
  updatedAt: Date;
  /** Set when entering payment_pending so sweepExpiredPaymentSessions can act. */
  paymentExpiresAt?: Date;
}

const sessionStore = new Map<number, SessionEntry>();

// ─── Read API ────────────────────────────────────────────────────────────────

/** Synchronous read from in-memory store. Returns 'inquiry' if unknown. */
export function getSessionStatusSync(chatId: number): SessionStatus {
  return sessionStore.get(chatId)?.status ?? SessionStatus.Inquiry;
}

/**
 * Read from in-memory store, then fall back to Supabase for cold starts.
 * Never throws.
 */
export async function getSessionStatus(chatId: number): Promise<SessionStatus> {
  const cached = sessionStore.get(chatId);
  if (cached) return cached.status;
  if (process.env.TELEGRAM_DRY_RUN === '1') return SessionStatus.Inquiry;

  try {
    const { data } = await supabase
      .from('tg_conversation_sessions')
      .select('status')
      .eq('chat_id', chatId)
      .single();

    if (data?.status) {
      const status = data.status as SessionStatus;
      sessionStore.set(chatId, { status, updatedAt: new Date() });
      return status;
    }
  } catch {
    // Supabase unavailable or column not yet migrated — default to inquiry.
  }

  return SessionStatus.Inquiry;
}

// ─── Transition API ──────────────────────────────────────────────────────────

/**
 * Transition a session to a new status.
 *
 * - Same-state no-ops are silently dropped.
 * - Invalid transitions log a warning and return without changing state.
 * - In-memory write is synchronous.
 * - Supabase write is best-effort (never throws).
 */
export async function transitionSessionStatus(
  chatId: number,
  newStatus: SessionStatus,
  opts?: { paymentExpiresAt?: Date; paymentId?: string },
): Promise<void> {
  if(newStatus===SessionStatus.PaymentPending&&process.env.TELEGRAM_DRY_RUN!=='1'){
    if(!opts?.paymentId)throw new Error('payment_attempt_binding_required');
    const read=()=>supabase.from('tg_conversation_sessions').select('status,status_updated_at,payment_attempt_id').eq('chat_id',chatId).single();
    const current=await read();
    if(current.error||!current.data)throw new Error('payment_session_unavailable');
    const row=current.data;
    if(row.status===SessionStatus.PaymentPending&&row.payment_attempt_id===opts.paymentId){
      sessionStore.set(chatId,{status:newStatus,updatedAt:new Date(),paymentExpiresAt:opts.paymentExpiresAt});
      return;
    }
    if(row.status!==SessionStatus.Active||!row.status_updated_at)throw new Error('payment_session_transition_unavailable');
    const now=new Date();
    const updated=await supabase.from('tg_conversation_sessions')
      .update({status:newStatus,payment_attempt_id:opts.paymentId,status_updated_at:now.toISOString(),updated_at:now.toISOString()})
      .eq('chat_id',chatId).eq('status',row.status).eq('status_updated_at',row.status_updated_at)
      .select('status,payment_attempt_id').maybeSingle();
    if(updated.error||updated.data?.status!==newStatus||updated.data?.payment_attempt_id!==opts.paymentId)
      throw new Error('payment_session_transition_unverified');
    sessionStore.set(chatId,{status:newStatus,updatedAt:now,paymentExpiresAt:opts.paymentExpiresAt});
    return;
  }
  // Always consult Supabase on cold start — in-memory store is empty per serverless invocation.
  const current = await getSessionStatus(chatId);

  if (current === newStatus) return;

  const allowed = ALLOWED[current];
  if (!allowed.includes(newStatus)) {
    console.warn(
      `[SessionStatus] Invalid transition chatId=${chatId} ` +
      `${current} → ${newStatus} — skipped`,
    );
    return;
  }

  const now = new Date();
  const existing = sessionStore.get(chatId);
  sessionStore.set(chatId, {
    status: newStatus,
    updatedAt: now,
    paymentExpiresAt: opts?.paymentExpiresAt ?? existing?.paymentExpiresAt,
  });

  console.log(`[SessionStatus] chatId=${chatId} ${current} → ${newStatus}`);

  // Best-effort Supabase write — gracefully ignores missing column.
  if (process.env.TELEGRAM_DRY_RUN === '1') return;

  runInBackground({
      correlationId: String(chatId),
      module: 'session-status',
      taskName: 'transitionSessionStatus_db',
      triggerId: String(chatId),
    }, async () => {
      const { error } = await supabase.from('tg_conversation_sessions').upsert({
        chat_id: chatId,
        status: newStatus,
        status_updated_at: now.toISOString(),
        updated_at: now.toISOString(),
      }, { onConflict: 'chat_id', ignoreDuplicates: false });
      if (error) throw new Error(`Supabase write failed chatId=${chatId}: ${error.message}`);
    });
}

/** Payment webhooks need a persisted transition before acknowledging completion. */
export async function persistPaymentSessionStatus(
  chatId: number,
  target: typeof SessionStatus.Paid | typeof SessionStatus.Cancelled,
  paymentId: string,
): Promise<void> {
  if (!Number.isSafeInteger(chatId)||!paymentId) throw new Error('payment_session_identity_invalid');
  const read = () => supabase.from('tg_conversation_sessions').select('status,payment_attempt_id').eq('chat_id', chatId).eq('payment_attempt_id',paymentId).single();
  const current = await read();
  if (current.error || !current.data || current.data.payment_attempt_id!==paymentId) throw new Error('payment_session_unavailable');
  const confirmed = (status: unknown) => status === target
    || (target === SessionStatus.Paid && status === SessionStatus.BookingConfirmed);
  let status = current.data.status as SessionStatus;
  if (!confirmed(status)) {
    if (status !== SessionStatus.PaymentPending && status !== SessionStatus.Expired) {
      throw new Error('payment_session_transition_unavailable');
    }
    const now = new Date().toISOString();
    const update = await supabase.from('tg_conversation_sessions')
      .update({ status: target, status_updated_at: now, updated_at: now })
      .eq('chat_id', chatId).eq('payment_attempt_id',paymentId).eq('status', status);
    if (update.error) throw new Error('payment_session_write_unavailable');
    const persisted = await read();
    if (persisted.error || persisted.data?.payment_attempt_id!==paymentId || !confirmed(persisted.data?.status)) throw new Error('payment_session_transition_unverified');
    status = persisted.data!.status as SessionStatus;
  }
  sessionStore.set(chatId, { status, updatedAt: new Date() });
}

// ─── Payment Expiry Helpers ──────────────────────────────────────────────────

/**
 * Store payment expiry time on an existing session entry.
 * Called by the orchestrator after createPaymentRequest returns.
 */
export function setPaymentExpiry(chatId: number, expiresAt: Date): void {
  const entry = sessionStore.get(chatId);
  if (entry) {
    sessionStore.set(chatId, { ...entry, paymentExpiresAt: expiresAt });
  }
}

/**
 * Scan for sessions with status=payment_pending whose payment window has
 * elapsed and transition them to 'expired'.
 *
 * Two-pass strategy:
 *   1. In-memory pass — catches sessions active in this process.
 *   2. Supabase pass — catches sessions from previous process instances
 *      (cold-start safe). Requires the migration to be applied; silently
 *      skips if the column is missing.
 *
 * Called from the cron job. Returns total count swept.
 */
export async function sweepExpiredPaymentSessions(): Promise<number> {
  const now = new Date();
  let swept = 0;

  // Pass 1 — in-memory
  for (const [chatId, entry] of Array.from(sessionStore.entries())) {
    if (
      entry.status === SessionStatus.PaymentPending &&
      entry.paymentExpiresAt &&
      entry.paymentExpiresAt < now
    ) {
      await transitionSessionStatus(chatId, SessionStatus.Expired);
      swept++;
    }
  }

  // Pass 2 — Supabase (catches sessions not in memory after cold start)
  // Uses status_updated_at as a proxy for when payment_pending was entered.
  // Default window: 30 minutes.  Silently skips if column not yet migrated.
  try {
    const cutoff = new Date(now.getTime() - 30 * 60 * 1000);
    const { data } = await supabase
      .from('tg_conversation_sessions')
      .select('chat_id')
      .eq('status', SessionStatus.PaymentPending)
      .lt('status_updated_at', cutoff.toISOString());

    for (const row of data ?? []) {
      if (!sessionStore.has(row.chat_id)) {
        // Seed memory so the transition guard sees payment_pending, not inquiry.
        sessionStore.set(row.chat_id, { status: SessionStatus.PaymentPending, updatedAt: new Date() });
        await transitionSessionStatus(row.chat_id, SessionStatus.Expired);
        swept++;
      }
    }
  } catch {
    // Column not yet migrated or Supabase unreachable — DB sweep skipped silently.
  }

  return swept;
}

/** Acceptance/admin escape hatch: force session back to inquiry, bypassing transition guards. */
export function forceResetSessionStatusForAcceptance(chatId: number): void {
  const now = new Date();
  sessionStore.set(chatId, { status: SessionStatus.Inquiry, updatedAt: now });
  if (process.env.TELEGRAM_DRY_RUN === '1') return;
  runInBackground(
    {
      correlationId: String(chatId),
      module: 'session-status',
      taskName: 'forceResetSessionStatusForAcceptance_db',
      triggerId: String(chatId),
    },
    async () => {
      const { error } = await supabase.from('tg_conversation_sessions').upsert(
        {
          chat_id: chatId,
          status: SessionStatus.Inquiry,
          status_updated_at: now.toISOString(),
          updated_at: now.toISOString(),
        },
        { onConflict: 'chat_id', ignoreDuplicates: false },
      );
      if (error) throw new Error(`Supabase write failed chatId=${chatId}: ${error.message}`);
    },
  );
}

/** @internal tests only */
export function __resetSessionStatusStoreForTests(): void {
  sessionStore.clear();
}
