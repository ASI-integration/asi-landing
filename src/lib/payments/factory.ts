import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { StripeProvider, assertStripePaymentAdmission } from './stripe';
import { YookassaProvider } from './yookassa';
import { PaymentProvider, PaymentProviderType, PaymentRequest } from './types';
import { claimPaymentOrder, finalizeClaimedPayment, dispatchDurablePayment, resolveOperationalPaymentPgUrl } from './db';
import {createHash,randomUUID} from 'node:crypto';
import { getYooKassaCredentials, isYooKassaEnabled } from './yookassa-env';

const inFlight=new Map<string,Promise<PaymentRequest>>();
const providers: Record<PaymentProviderType, PaymentProvider> = {
  stripe: new StripeProvider(),
  yookassa: new YookassaProvider(),
};

export function getProvider(name: PaymentProviderType): PaymentProvider {
  return providers[name];
}

/**
 * Resolves the payment provider for a given request.
 *
 * Priority:
 *   1. Explicit provider if passed in params
 *   2. Business config: RUB → yookassa
 *   3. Currency fallback: all others → stripe
 */
function resolveProvider(currency: string, explicit?: PaymentProviderType): PaymentProviderType {
  if (explicit) return explicit;
  if (currency === 'RUB') return 'yookassa';
  return 'stripe';
}

export interface CreatePaymentParams {
  amount: number;
  currency: string;
  /** Opaque per-checkout key, not a shared hash of public tariff fields. */
  checkoutRequestId?: string;
  chatId?: string;
  reservationId?: string;
  propertyId?: string;
  listingId?: string;
  guestId?: string;
  description?: string;
  serviceType?: string;
  expiresAt?: Date;
  /** Override provider explicitly; omit to let resolveProvider decide. */
  provider?: PaymentProviderType;
}

/**
 * Creates a real provider payment session and persists the record.
 *
 * Returns an existing active (pending / requires_action) payment for the same
 * chatId if one already exists — preventing duplicate checkout sessions for
 * the same guest context.
 */
export async function createPaymentRequest(params: CreatePaymentParams): Promise<PaymentRequest> {
  guardExternalEffect('payments.createPaymentRequest');
  // Fail before reserving an order in a runtime without a durable dispatcher.
  if(process.env.NODE_ENV!=='test')resolveOperationalPaymentPgUrl();
  const providerName = resolveProvider(params.currency, params.provider);
  // No durable claim if this provider is not admitted for real dispatch.
  const merchantRef=providerName==='yookassa'?getYooKassaCredentials()?.shopId:undefined;
  if(process.env.NODE_ENV!=='test'&&providerName==='yookassa'&&!merchantRef)throw Error('yookassa_provider_unavailable');
  if(providerName==='stripe')assertStripePaymentAdmission();
  if(!Number.isFinite(params.amount)||params.amount<=0||!params.currency)throw Error('invalid_payment_terms');
  if(params.checkoutRequestId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.checkoutRequestId))throw Error('invalid_checkout_request_id');
  const requestKey=!params.chatId&&!(params.reservationId&&params.propertyId)?createHash('sha256').update('legacy-checkout-v1:'+ (params.checkoutRequestId?.toLowerCase()??randomUUID())).digest('hex'):undefined;
  const id = `pay_${randomUUID()}`;
  const now = new Date();

  // Build the request sent to the provider (no status/provider-assigned fields yet)
  const requestForProvider: Omit<
    PaymentRequest,
    'provider' | 'providerTransactionId' | 'status' | 'createdAt' | 'updatedAt' | 'paymentUrl'
  > = {
    id,
    providerMerchantRef:merchantRef,
    amount: params.amount,
    currency: params.currency,
    chatId: params.chatId,
    reservationId: params.reservationId,
    propertyId: params.propertyId,
    listingId: params.listingId,
    guestId: params.guestId,
    description: params.description,
    serviceType: params.serviceType,
    expiresAt: params.expiresAt,
  };

  const candidate:PaymentRequest={...requestForProvider,requestKey,provider:providerName,providerTransactionId:null,providerIdempotencyKey:id,providerRetryUntil:new Date(now.getTime()+23*3600000),status:'PENDING_PROVIDER',createdAt:now,updatedAt:now};
  const claim=await claimPaymentOrder(candidate);
  if(providerName==='yookassa'&&(claim.payment.providerMerchantRef!==merchantRef||(process.env.NODE_ENV!=='test'&&!claim.payment.providerMerchantRef)))throw Error('payment_merchant_binding_mismatch');
  // Every production dispatcher (first attempt and recovery) uses the same
  // database transaction. A second process rereads after the first commits.
  if(process.env.NODE_ENV!=='test'&&claim.payment.status==='PENDING_PROVIDER'){
    const active=claim.payment;
    if(active.chatId!==params.chatId||active.reservationId!==params.reservationId||active.propertyId!==params.propertyId||active.guestId!==params.guestId||active.amount!==params.amount||active.currency!==params.currency||active.provider!==providerName||active.listingId!==params.listingId||active.serviceType!==params.serviceType||active.description!==params.description)throw Error('active_payment_terms_conflict');
    return dispatchDurablePayment(active,async(current,assertConnected)=>{
      const provider=getProvider(current.provider);
      if(!provider.reconcileClaim)throw Error('payment_reconcile_unavailable');
      const found=await provider.reconcileClaim(current);
      assertConnected();if(found)return found;
      const until=current.providerRetryUntil?.getTime();
      if(!until||!Number.isFinite(until)||Date.now()>=until||until>current.createdAt.getTime()+23*3600000||(current.expiresAt&&current.expiresAt.getTime()<=Date.now()))return null;
      const created=await provider.createPaymentLink(current);assertConnected();
      return {...created,status:'pending'};
    });
  }
  if(!claim.claimed){
    const active=claim.payment;
    if(active.chatId!==params.chatId||active.reservationId!==params.reservationId||active.propertyId!==params.propertyId||active.guestId!==params.guestId)throw Error('active_payment_scope_conflict');
    if(active.amount!==params.amount||active.currency!==params.currency||active.provider!==providerName||active.listingId!==params.listingId||active.serviceType!==params.serviceType)throw Error('active_payment_terms_conflict');
    if(active.status==='PENDING_PROVIDER'){
      const running=inFlight.get(active.id);if(running)return running;
      const recovery=getProvider(active.provider).reconcileClaim;
      if(!recovery)return active;
      const run=(async()=>{
        const found=await recovery.call(getProvider(active.provider),active);
        if(!found){
          // A complete authenticated provider search returned no matching order.
          // Never allocate another ID. Retry only within a conservative part of
          // the documented 24h idempotency guarantee, with persisted original terms.
          const until=active.providerRetryUntil?.getTime();
          if(active.providerTransactionId!==null||active.providerIdempotencyKey!==active.id||!until||!Number.isFinite(until)||Date.now()>=until||until>active.createdAt.getTime()+23*3600000||(active.expiresAt&&active.expiresAt.getTime()<=Date.now()))return active;
          if(active.description!==params.description)throw Error('active_payment_terms_conflict');
          const {transactionId,paymentUrl}=await getProvider(active.provider).createPaymentLink(active);
          return finalizeClaimedPayment({...active,providerTransactionId:transactionId,paymentUrl,status:'pending',updatedAt:new Date()});
        }
        // Authenticated reconciliation binds the ID and actual status together.
        // Notifications remain on the verified webhook path.
        return finalizeClaimedPayment({...active,providerTransactionId:found.transactionId,paymentUrl:found.status==='pending'?found.paymentUrl:undefined,status:found.status,updatedAt:new Date()});
      })();inFlight.set(active.id,run);
      try{return await run;}finally{if(inFlight.get(active.id)===run)inFlight.delete(active.id);}
    }
    if(active.expiresAt&&active.expiresAt.getTime()<=Date.now())return {...active,paymentUrl:undefined};
    return active;
  }
  const dispatch=(async():Promise<PaymentRequest>=>{
  const provider = getProvider(providerName);
  if (providerName === 'yookassa' && provider instanceof YookassaProvider && !isYooKassaEnabled()) {
    const disabled = await provider.createPayment(requestForProvider);
    const record: PaymentRequest = {
      ...requestForProvider,
      requestKey,
      provider: providerName,
      providerTransactionId: disabled.transactionId,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    return finalizeClaimedPayment(record);
  }

  const { paymentUrl, transactionId } = await provider.createPaymentLink(requestForProvider);

  const record: PaymentRequest = {
    ...candidate,
    requestKey,
    provider: providerName,
    providerTransactionId: transactionId,
    status: 'pending',
    paymentUrl,
    createdAt: now,
    updatedAt: now,
  };

  return finalizeClaimedPayment(record);
  })();inFlight.set(id,dispatch);
  try{return await dispatch;}finally{if(inFlight.get(id)===dispatch)inFlight.delete(id);}
}
