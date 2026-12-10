import { supabase } from '@/lib/supabase';

export async function hasUnifiedSubscriptionEntitlement(accountId: string, propertyId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('ru_asi_has_active_subscription', {
    p_account_id: accountId, p_property_id: propertyId,
  });
  return !error && data === true;
}

/** Called only with the authenticated provider payment, after webhook verification.
 * The pre-bound server order is the source of scope, amount, and period. */
export async function settleUnifiedSubscription(input: {
  orderId: string; paymentId: string; amountMinor: number; currency: string;
  status: 'paid' | 'cancelled'; merchantRef: string;
}): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.orderId)
      || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0
      || input.currency !== 'RUB' || !input.merchantRef?.trim()) throw new Error('Invalid unified subscription settlement');
  const { data, error } = await supabase.rpc('ru_asi_settle_unified_subscription', {
    p_order_id: input.orderId, p_payment_id: input.paymentId,
    p_amount_minor: input.amountMinor, p_currency: input.currency, p_status: input.status, p_merchant_ref:input.merchantRef,
  });
  if (error || data !== true) throw new Error('Unified subscription settlement rejected');
}
