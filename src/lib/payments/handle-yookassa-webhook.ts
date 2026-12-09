import { NextResponse } from 'next/server';
import { getProvider } from '@/lib/payments/factory';
import { settleVerifiedOperationalPayment } from '@/lib/payments/db';
import { claimWebhookEvent, readDurableWebhookCompletion } from '@/lib/payments/events';
import { sendPaymentConfirmation } from '@/lib/communication/notifications';
import { SessionStatus, persistPaymentSessionStatus } from '@/lib/communication/session-status';
import { getYooKassaCredentials, isYooKassaEnabled, YOOKASSA_PENDING_REVIEW_MESSAGE } from '@/lib/payments/yookassa-env';
import { RU_UNIFIED_PLAN_CODE } from '@/lib/ru-commercial-pilot/unified-plan';
import { settleUnifiedSubscription } from '@/lib/ru-commercial-pilot/unified-subscription';
import { guardExternalEffect } from '@/lib/safety/no-external-effects';

/**
 * Общая обработка уведомлений ЮKassa.
 * Доступно как POST /api/webhooks/yookassa и POST /api/payments/webhook.
 */
export async function handleYookassaWebhook(req: Request): Promise<NextResponse> {
  try {
    if (!isYooKassaEnabled()) {
      return NextResponse.json({
        received: false,
        handled: false,
        status: 'disabled',
        message: YOOKASSA_PENDING_REVIEW_MESSAGE,
      }, { status: 503 });
    }

    const verified = await isYooKassaWebhookSourceVerified(req);
    if (!verified) {
      console.error('[YooKassa Webhook] Trusted source verification unavailable');
      return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
    }

    const provider = getProvider('yookassa');
    // Only the authoritative API object may reach payment processing.
    const bodyText = JSON.stringify({ type: 'notification', event: verified.event, object: verified.payment });

    const { transactionId, status, eventId, rawEvent } = await provider.parseWebhookEvent(
      bodyText,
      ''
    );

    const raw = rawEvent as { event?: string; object?: Record<string, unknown> };
    console.log(
      `[YooKassa Webhook] event=${raw?.event ?? '?'} eventId=${eventId} tx=${transactionId} status=${status}`
    );

    const paymentObj = raw?.object ?? {};
    const meta = paymentObj.metadata as Record<string, string> | undefined;
    if (meta?.plan_code === RU_UNIFIED_PLAN_CODE) {
      // Only verified provider data and an exact server-bound order may grant entitlement.
      if (paymentObj.test !== false || (status !== 'paid' && status !== 'cancelled')) {
        throw new Error('Unified subscription requires a non-test terminal payment');
      }
      // The order row is the durable claim. Its locked settlement is idempotent
      // across concurrent delivery and a lost RPC response.
      await settleUnifiedSubscription({
        orderId: String(meta.order_id ?? ''), paymentId: transactionId,
        amountMinor: verified.amountMinor, currency: verified.currency, status, merchantRef:verified.merchantRef,
      });
      return NextResponse.json({ received: true });
    }
    // Legacy checkout creation is disabled. Metadata is never local order evidence.
    // Only the existing unified order settlement RPC may grant subscription access.
    if (meta?.user_id || meta?.userId || meta?.plan_code) {
      throw new Error('Legacy subscription payment not supported; verified unified order required');
    }
    if (paymentObj.test !== false || (status !== 'paid' && status !== 'cancelled')) {
      throw new Error('Operational settlement requires a non-test terminal payment');
    }
    const completionScope = 'yookassa-operational-completion-v2';
    const completionId = `${verified.event}:${transactionId}`;
    if (await readDurableWebhookCompletion(completionScope, completionId)) return NextResponse.json({ received: true });
    // A legacy marker is only a claim, not proof of completed work. Never
    // replay settlement or guest notifications across the cutover.
    if (await readDurableWebhookCompletion('yookassa', eventId ?? transactionId)) {
      return NextResponse.json({ received: true, status: 'legacy_claim_requires_reconciliation' }, { status: 503 });
    }
    const payment = await settleVerifiedOperationalPayment({
      transactionId, amount: verified.amountMinor, currency: verified.currency, status, merchantRef:verified.merchantRef,
      ...(meta?.payment_id?{localOrderId:meta.payment_id}:{}),
    });

    if (status === 'paid' && payment.chatId) {
      const numericChatId = Number(payment.chatId);
      await persistPaymentSessionStatus(numericChatId, SessionStatus.Paid, payment.id);
      const outcome = await sendPaymentConfirmation({
        paymentId: payment.id,
        chatId: numericChatId,
        amount: payment.amount,
        currency: payment.currency,
        serviceType: payment.serviceType,
      });
      if (outcome !== 'sent') {
        return NextResponse.json({ received: true, status: 'confirmation_unresolved' }, { status: 503 });
      }
    }

    if (status === 'cancelled' && payment.chatId) {
      await persistPaymentSessionStatus(Number(payment.chatId), SessionStatus.Cancelled, payment.id);
    }

    // Mark completion only after idempotent settlement and follow-up work.
    await claimWebhookEvent(completionScope, completionId);
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error('[YooKassa Webhook Error]', err);
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}

type VerifiedYooKassaNotification = {
  event: 'payment.succeeded' | 'payment.canceled';
  payment: Record<string, unknown>;
  amountMinor: number;
  merchantRef: string;
  currency: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/**
 * YooKassa documents verification by current API object status or trusted
 * transport IP: https://yookassa.ru/developers/using-api/webhooks
 * Standard Request has no trusted transport-peer address. Never accept
 * Forwarded/X-Forwarded-For as identity. Verify supported terminal notifications
 * by an authenticated GET to the fixed provider origin; discard all caller
 * metadata and use only the payment object returned by YooKassa.
 * Network/auth failures throw before any idempotency claim or local mutation.
 */
export async function isYooKassaWebhookSourceVerified(req: Request): Promise<VerifiedYooKassaNotification | null> {
  const credentials = getYooKassaCredentials();
  if (!credentials) return null;
  let notification: Record<string, unknown> | null;
  try {
    notification = asRecord(await req.json());
  } catch {
    return null;
  }
  if (!notification || notification.type !== 'notification') return null;
  const event = notification.event;
  if (event !== 'payment.succeeded' && event !== 'payment.canceled') return null;
  const expectedStatus = event === 'payment.succeeded' ? 'succeeded' : 'canceled';
  const claimed = asRecord(notification.object);
  const paymentId = claimed?.id;
  if (typeof paymentId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paymentId)
      || claimed?.status !== expectedStatus) return null;

  guardExternalEffect('yookassa.verifyWebhookPayment');
  const response = await fetch('https://api.yookassa.ru/v3/payments/' + encodeURIComponent(paymentId), {
    method: 'GET',
    headers: {
      Authorization: 'Basic ' + Buffer.from(credentials.shopId + ':' + credentials.secretKey).toString('base64'),
      Accept: 'application/json',
    },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('YooKassa payment verification unavailable');
  const payment = asRecord(await response.json());
  if (!payment || payment.id !== paymentId || payment.status !== expectedStatus
      || payment.paid !== (expectedStatus === 'succeeded')) return null;
  const amount = asRecord(payment.amount);
  const value = amount?.value;
  const currency = amount?.currency;
  if (typeof value !== 'string' || !/^\d{1,12}\.\d{2}$/.test(value)
      || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return null;
  const amountMinor = Number(value.replace('.', ''));
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return null;
  return { event, payment, amountMinor, currency, merchantRef:credentials.shopId };
}
