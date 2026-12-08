import { replyToTelegram } from '../telegram';
import { shouldSuppressTelegramOutbound } from './telegram-outbound-safe-mode';
import { guardExternalEffect } from '../safety/no-external-effects';
import {
  claimPaymentConfirmation,
  claimWebhookEvent,
  readDurableWebhookCompletion,
} from '../payments/events';

export async function sendPaymentConfirmation(params: {
  paymentId: string;
  chatId: number;
  amount: number;
  currency: string;
  serviceType?: string;
}): Promise<'sent' | 'unresolved'> {
  const { paymentId, chatId, serviceType } = params;
  const scope = 'payment-confirmation-delivered';
  if (await readDurableWebhookCompletion(scope, paymentId)) return 'sent';

  if (shouldSuppressTelegramOutbound(chatId)) return 'unresolved';
  guardExternalEffect('payment.confirmation');
  if (!(await claimPaymentConfirmation(paymentId))) {
    return await readDurableWebhookCompletion(scope, paymentId) ? 'sent' : 'unresolved';
  }

  const text = serviceType
    ? `✅ Payment received. Your request for "${serviceType}" is being processed.`
    : `✅ Payment received. Your request is being processed.`;

  // A failed or interrupted transport can have delivered the message. Keep the claim.
  if (!await replyToTelegram(chatId, text, { handler: 'payment-confirmation', requireDeliveryReceipt: true })) {
    return 'unresolved';
  }
  await claimWebhookEvent(scope, paymentId);
  return 'sent';
}
