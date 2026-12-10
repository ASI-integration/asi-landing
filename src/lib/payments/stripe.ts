import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import Stripe from 'stripe';
import { PaymentProvider, PaymentRequest, PaymentStatus, RecoveredProviderPayment } from './types';

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

export function assertStripePaymentAdmission():void {
  // RU release: Stripe is not an admitted production provider.
  if(process.env.NODE_ENV==='production')throw Error('stripe_provider_unavailable');
  if(process.env.NODE_ENV==='test')return;
  const key=process.env.STRIPE_SECRET_KEY?.trim()??'';
  if(!/^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}$/.test(key))throw Error('stripe_provider_unavailable');
}
function getStripeClient(){
  assertStripePaymentAdmission();
  return new Stripe(process.env.STRIPE_SECRET_KEY?.trim()||(process.env.NODE_ENV==='test'?'sk_test_fake':''),{timeout:5000,maxNetworkRetries:0});
}
function webhookSecret(){
  const secret=process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if(process.env.NODE_ENV!=='test'&&(!secret||!/^whsec_[A-Za-z0-9]{16,}$/.test(secret)))throw Error('stripe_webhook_unavailable');
  return secret||'whsec_fake';
}

export class StripeProvider implements PaymentProvider {
  async createPaymentLink(
    params: Omit<PaymentRequest, 'provider' | 'providerTransactionId' | 'status' | 'createdAt' | 'updatedAt' | 'paymentUrl'>
  ): Promise<{ paymentUrl: string; transactionId: string }> {
    guardExternalEffect('stripe.createPaymentLink');
    const description = [
      params.description,
      params.reservationId ? `Reservation: ${params.reservationId}` : null,
      params.propertyId ? `Property: ${params.propertyId}` : null,
    ]
      .filter(Boolean)
      .join(' | ') || undefined;

    const session = await getStripeClient().checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [
        {
          price_data: {
            currency: params.currency.toLowerCase(),
            product_data: {
              name: params.serviceType || 'ASI Service',
              ...(description ? { description } : {}),
            },
            unit_amount: Math.round(params.amount * 100),
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      success_url: `${APP_URL}/payments/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${APP_URL}/payments/cancel`,
      metadata: {
        paymentRequestId: params.id,
        reservationId: params.reservationId || '',
        propertyId: params.propertyId || '',
        guestId: params.guestId || '',
        chatId: params.chatId || '',
        serviceType: params.serviceType || '',
      },
    }, { idempotencyKey: params.id });

    return {
      paymentUrl: session.url!,
      transactionId: session.id,
    };
  }

  async reconcileClaim(payment:PaymentRequest):Promise<RecoveredProviderPayment|null>{
    guardExternalEffect('stripe.reconcileClaim');
    let cursor:string|undefined;const matches:Stripe.Checkout.Session[]=[];
    for(let page=0;page<10;page++){
      const list=await getStripeClient().checkout.sessions.list({created:{gte:Math.floor(payment.createdAt.getTime()/1000)-60},limit:100,...(cursor?{starting_after:cursor}:{})});
      matches.push(...list.data.filter(row=>row.metadata?.paymentRequestId===payment.id));
      if(!list.has_more){
        if(matches.length>1)throw Error('provider_reconcile_ambiguous');
        const row=matches[0];if(!row)return null;
        if(row.amount_total!==Math.round(payment.amount*100)||row.currency!==payment.currency.toLowerCase())throw Error('provider_reconcile_terms_conflict');
        if(row.payment_status==='paid')return {transactionId:row.id,status:'paid'};
        if(row.status==='expired')return {transactionId:row.id,status:'expired'};
        if(row.status==='open'&&row.url)return {transactionId:row.id,paymentUrl:row.url,status:'pending'};
        throw Error('provider_reconcile_state_unknown');
      }
      const next=list.data.at(-1)?.id;if(!next||next===cursor)throw Error('provider_reconcile_pagination_invalid');cursor=next;
    }
    throw Error('provider_reconcile_limit');
  }

  verifyWebhookSignature(payload: string | Buffer, signature: string): boolean {
    try {
      getStripeClient().webhooks.constructEvent(payload, signature, webhookSecret());
      return true;
    } catch {
      return false;
    }
  }

  async parseWebhookEvent(
    payload: string | Buffer,
    signature: string
  ): Promise<{ transactionId: string; status: PaymentStatus; eventId?: string; rawEvent: unknown }> {
    const event = getStripeClient().webhooks.constructEvent(payload, signature, webhookSecret());

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const status: PaymentStatus =
        session.payment_status === 'paid' ? 'paid' : 'requires_action';
      return { transactionId: session.id, status, eventId: event.id, rawEvent: event };
    }

    if (event.type === 'checkout.session.expired') {
      const session = event.data.object as Stripe.Checkout.Session;
      return { transactionId: session.id, status: 'expired', eventId: event.id, rawEvent: event };
    }

    if (event.type === 'checkout.session.async_payment_failed') {
      const session = event.data.object as Stripe.Checkout.Session;
      return { transactionId: session.id, status: 'failed', eventId: event.id, rawEvent: event };
    }

    return {
      transactionId: (event.data.object as { id: string }).id,
      status: 'pending',
      eventId: event.id,
      rawEvent: event,
    };
  }
}
