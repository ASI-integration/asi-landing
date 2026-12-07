import { NextResponse } from 'next/server';
import { getProvider } from '@/lib/payments/factory';
import { updatePaymentStatus, getPaymentByTransactionId } from '@/lib/payments/db';
import { sendPaymentConfirmation } from '@/lib/communication/notifications';
import { claimWebhookEvent, releaseWebhookEvent } from '@/lib/payments/events';
import { supabase } from '@/lib/supabase';
import { sendTelegramMessage } from '@/lib/telegram';
import { SessionStatus, transitionSessionStatus } from '@/lib/communication/session-status';
import { getYooKassaCredentials, isYooKassaEnabled, YOOKASSA_PENDING_REVIEW_MESSAGE } from '@/lib/payments/yookassa-env';
import { RU_UNIFIED_PLAN_CODE } from '@/lib/ru-commercial-pilot/unified-plan';
import { settleUnifiedSubscription } from '@/lib/ru-commercial-pilot/unified-subscription';
import { guardExternalEffect } from '@/lib/safety/no-external-effects';

/**
 * Общая обработка уведомлений ЮKassa.
 * Доступно как POST /api/webhooks/yookassa и POST /api/payments/webhook.
 */
export async function handleYookassaWebhook(req: Request): Promise<NextResponse> {
  let claimedEventId: string | undefined;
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

    if (eventId && !(await claimWebhookEvent('yookassa', eventId))) {
      console.log(`[YooKassa Webhook] Event ${eventId} already processed, skipping.`);
      return NextResponse.json({ received: true });
    }
    claimedEventId = eventId;

    // Подписка (дашборд): metadata.user_id или metadata.userId из /api/payments/create
    const paymentObj = raw?.object ?? {};
    const meta = paymentObj.metadata as Record<string, string> | undefined;
    if (meta?.plan_code === RU_UNIFIED_PLAN_CODE) {
      // Only verified provider data and an exact server-bound order may grant entitlement.
      if (paymentObj.test !== false || (status !== 'paid' && status !== 'cancelled')) {
        throw new Error('Unified subscription requires a non-test terminal payment');
      }
      await settleUnifiedSubscription({
        orderId: String(meta.order_id ?? ''), paymentId: transactionId,
        amountMinor: verified.amountMinor, currency: verified.currency, status,
      });
      return NextResponse.json({ received: true });
    }
    const userId = meta?.user_id || meta?.userId;
    const paymentMethodId = (paymentObj.payment_method as Record<string, string> | undefined)?.id;

    const isSubscriptionSuccess =
      raw?.event === 'payment.succeeded' && userId && status === 'paid';

    if (isSubscriptionSuccess) {
      const { data: existing } = await supabase
        .from('payments')
        .select('id')
        .eq('yookassa_payment_id', transactionId)
        .single();

      const amountRaw = (paymentObj.amount as { value?: string } | undefined)?.value;
      const amountCents = amountRaw ? Math.round(parseFloat(amountRaw) * 100) : 0;

      if (existing) {
        await supabase.from('payments').update({ status: 'succeeded' }).eq('yookassa_payment_id', transactionId);
      } else {
        await supabase.from('payments').insert({
          user_id: userId,
          yookassa_payment_id: transactionId,
          amount: amountCents,
          status: 'succeeded',
        });
      }

      const periodEnd = new Date();
      periodEnd.setDate(periodEnd.getDate() + 30);
      const { error: subError } = await supabase
        .from('subscriptions')
        .update({
          status: 'active',
          current_period_end: periodEnd.toISOString(),
          payment_method_id: paymentMethodId ?? null,
        })
        .eq('user_id', userId);

      if (subError) {
        console.error('[YooKassa Webhook] subscriptions update failed', subError);
      } else {
        console.log(`[YooKassa Webhook] payment.succeeded → subscription active user_id=${userId}`);
      }

      const { data: user } = await supabase.from('users').select('email').eq('id', userId).single();
      await sendTelegramMessage(`✅ Subscription payment: ${user?.email ?? userId}`);

      return NextResponse.json({ received: true });
    }

    const payment = await getPaymentByTransactionId(transactionId);
    if (!payment) {
      console.warn(`[YooKassa Webhook] Unrecognized transaction ID ${transactionId}`);
      return NextResponse.json({ received: true });
    }

    if (payment.provider !== 'yookassa' || payment.amount !== verified.amountMinor || payment.currency !== verified.currency) {
      throw new Error('Verified YooKassa payment does not match local payment');
    }

    const updated = await updatePaymentStatus(transactionId, status);
    console.log(`[YooKassa Webhook] Status update tx=${transactionId} status=${status} changed=${updated}`);

    if (status === 'paid' && payment.chatId) {
      const numericChatId = parseInt(payment.chatId, 10);
      await sendPaymentConfirmation({
        paymentId: payment.id,
        chatId: numericChatId,
        amount: payment.amount,
        currency: payment.currency,
        serviceType: payment.serviceType,
      });
      await transitionSessionStatus(numericChatId, SessionStatus.Paid);
    }

    if (updated && status === 'cancelled' && payment.chatId) {
      await transitionSessionStatus(parseInt(payment.chatId, 10), SessionStatus.Cancelled);
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    if (claimedEventId) await releaseWebhookEvent('yookassa', claimedEventId);
    console.error('[YooKassa Webhook Error]', err);
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}

type VerifiedYooKassaNotification = {
  event: 'payment.succeeded' | 'payment.canceled';
  payment: Record<string, unknown>;
  amountMinor: number;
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
  return { event, payment, amountMinor, currency };
}
