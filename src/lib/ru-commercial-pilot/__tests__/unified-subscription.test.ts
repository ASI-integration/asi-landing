import { beforeEach, describe, expect, it, vi } from 'vitest';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }));
import { RU_UNIFIED_PLAN_CODE, RU_UNIFIED_PRODUCTS } from '../unified-plan';
import { hasUnifiedSubscriptionEntitlement, settleUnifiedSubscription } from '../unified-subscription';

const order = {
  orderId:'10000000-0000-4000-8000-000000000001',paymentId:'provider-1',
  amountMinor:12345,currency:'RUB',merchantRef:'shop-fixture',status:'paid' as const,
};
beforeEach(() => rpc.mockReset());
describe('unified RU subscription boundary', () => {
  it('defines one product with all four modules', () => {
    expect(RU_UNIFIED_PLAN_CODE).toBe('asi_global_unified_v1');
    expect(RU_UNIFIED_PRODUCTS).toEqual(['location','guest_communications','booking_management','channel_manager']);
  });
  it('requires an exact affirmative account/property result', async () => {
    rpc.mockResolvedValueOnce({data:true,error:null}).mockResolvedValueOnce({data:false,error:null}).mockResolvedValueOnce({data:null,error:{message:'unavailable'}});
    expect(await hasUnifiedSubscriptionEntitlement('a','p')).toBe(true);
    expect(rpc).toHaveBeenCalledWith('ru_asi_has_active_subscription',{p_account_id:'a',p_property_id:'p'});
    expect(await hasUnifiedSubscriptionEntitlement('a','other')).toBe(false);
    expect(await hasUnifiedSubscriptionEntitlement('a','p')).toBe(false);
  });
  it('rejects invalid quote or order before writing', async () => {
    await expect(settleUnifiedSubscription({...order,amountMinor:0})).rejects.toThrow();
    await expect(settleUnifiedSubscription({...order,orderId:'forged'})).rejects.toThrow();
    await expect(settleUnifiedSubscription({...order,currency:'USD'})).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
  it('requires exact server-side settlement match', async () => {
    rpc.mockResolvedValueOnce({data:false,error:null}).mockResolvedValueOnce({data:true,error:null});
    await expect(settleUnifiedSubscription(order)).rejects.toThrow('settlement rejected');
    await expect(settleUnifiedSubscription(order)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenLastCalledWith('ru_asi_settle_unified_subscription',{
      p_order_id:order.orderId,p_payment_id:order.paymentId,p_amount_minor:order.amountMinor,p_currency:'RUB',p_status:'paid',p_merchant_ref:'shop-fixture',
    });
  });
});
