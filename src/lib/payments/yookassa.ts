import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { PaymentProvider, PaymentRequest, PaymentStatus, RecoveredProviderPayment } from './types';
import {
  COMMUNICATION_PILOT_PAYMENT_DESCRIPTION,
  getYooKassaCredentials,
  getYooKassaReturnUrl,
  isYooKassaEnabled,
  YOOKASSA_PENDING_REVIEW_MESSAGE,
} from './yookassa-env';

export type YooKassaDisabledPayment = {
  provider: 'yookassa';
  status: 'disabled';
  paymentUrl: null;
  transactionId: null;
  message: string;
};

export type YooKassaPaymentStatus = {
  provider: 'yookassa';
  status: 'disabled' | PaymentStatus;
  transactionId: string | null;
  message?: string;
};

export type YooKassaWebhookResult = {
  provider: 'yookassa';
  received: boolean;
  handled: boolean;
  status: 'disabled' | PaymentStatus;
  transactionId: string | null;
  eventId?: string;
  message?: string;
};

type YooKassaPaymentInput = Omit<
  PaymentRequest,
  'provider' | 'providerTransactionId' | 'status' | 'createdAt' | 'updatedAt' | 'paymentUrl'
>;

export interface YooKassaProviderSkeleton {
  createPayment(params: YooKassaPaymentInput): Promise<YooKassaDisabledPayment>;
  getPaymentStatus(transactionId: string): Promise<YooKassaPaymentStatus>;
  handleWebhook(payload: string | Buffer, signature?: string): Promise<YooKassaWebhookResult>;
}

export class YooKassaDisabledError extends Error {
  constructor() {
    super(YOOKASSA_PENDING_REVIEW_MESSAGE);
    this.name = 'YooKassaDisabledError';
  }
}

export class YookassaProvider implements PaymentProvider, YooKassaProviderSkeleton {
  async createPayment(_params: YooKassaPaymentInput): Promise<YooKassaDisabledPayment> {
    guardExternalEffect('yookassa.createPayment');
    return {
      provider: 'yookassa',
      status: 'disabled',
      paymentUrl: null,
      transactionId: null,
      message: YOOKASSA_PENDING_REVIEW_MESSAGE,
    };
  }

  async getPaymentStatus(_transactionId: string): Promise<YooKassaPaymentStatus> {
    return {
      provider: 'yookassa',
      status: 'disabled',
      transactionId: null,
      message: YOOKASSA_PENDING_REVIEW_MESSAGE,
    };
  }

  async handleWebhook(payload: string | Buffer, signature = ''): Promise<YooKassaWebhookResult> {
    if (!isYooKassaEnabled()) {
      return {
        provider: 'yookassa',
        received: true,
        handled: false,
        status: 'disabled',
        transactionId: null,
        message: YOOKASSA_PENDING_REVIEW_MESSAGE,
      };
    }

    const event = await this.parseWebhookEvent(payload, signature);
    return {
      provider: 'yookassa',
      received: true,
      handled: false,
      status: event.status,
      transactionId: event.transactionId,
      eventId: event.eventId,
    };
  }

  async createPaymentLink(params: YooKassaPaymentInput): Promise<{ paymentUrl: string; transactionId: string }> {
    guardExternalEffect('yookassa.createPaymentLink');
    const credentials = getYooKassaCredentials();
    if (!credentials) {
      await this.createPayment(params);
      throw new YooKassaDisabledError();
    }

    if((params.providerMerchantRef!==undefined||process.env.NODE_ENV!=='test')&&params.providerMerchantRef!==credentials.shopId)throw Error('payment_merchant_binding_mismatch');
    const response = await fetch('https://api.yookassa.ru/v3/payments', {
      method: 'POST',
      redirect:'error',signal:AbortSignal.timeout(10000),
      headers: {
        Authorization: `Basic ${Buffer.from(`${credentials.shopId}:${credentials.secretKey}`).toString('base64')}`,
        'Content-Type': 'application/json',
        'Idempotence-Key': params.id,
      },
      body: JSON.stringify({
        amount: {
          value: (params.amount / 100).toFixed(2),
          currency: params.currency,
        },
        capture: true,
        confirmation: {
          type: 'redirect',
          return_url: getYooKassaReturnUrl(params.reservationId ?? params.id),
        },
        description: params.description || COMMUNICATION_PILOT_PAYMENT_DESCRIPTION,
        metadata: {
          payment_id: params.id,
          service_type: params.serviceType ?? 'communication_pilot_object_month',
          ...(params.reservationId ? { request_id: params.reservationId } : {}),
        },
      }),
    });

    if (!response.ok) {
      throw new Error('YooKassa payment creation failed');
    }

    const payment = await response.json() as {
      id?: string;
      confirmation?: { confirmation_url?: string };
    };
    const paymentUrl = payment.confirmation?.confirmation_url;
    if (!payment.id || !paymentUrl) {
      throw new Error('YooKassa payment response is incomplete');
    }

    return { paymentUrl, transactionId: payment.id };
  }

  async reconcileClaim(payment:PaymentRequest):Promise<RecoveredProviderPayment|null>{
    guardExternalEffect('yookassa.reconcileClaim');
    const credentials=getYooKassaCredentials();if(!credentials)throw new YooKassaDisabledError();
    if((payment.providerMerchantRef!==undefined||process.env.NODE_ENV!=='test')&&payment.providerMerchantRef!==credentials.shopId)throw Error('payment_merchant_binding_mismatch');
    type Row={id:string;status:string;paid:boolean;test:boolean;metadata?:Record<string,string>;amount?:{value:string;currency:string};confirmation?:{confirmation_url?:string}};
    const matches:Row[]=[];let cursor:string|undefined;
    for(let page=0;page<10;page++){
      const url=new URL('https://api.yookassa.ru/v3/payments');url.searchParams.set('limit','100');url.searchParams.set('created_at.gte',new Date(payment.createdAt.getTime()-60000).toISOString());if(cursor)url.searchParams.set('cursor',cursor);
      const response=await fetch(url.toString(),{method:'GET',headers:{Authorization:'Basic '+Buffer.from(credentials.shopId+':'+credentials.secretKey).toString('base64'),Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error('provider_reconcile_unavailable');
      const list=await response.json() as {items?:Row[];next_cursor?:string};if(!Array.isArray(list.items))throw Error('provider_reconcile_invalid');
      matches.push(...list.items.filter(row=>row.metadata?.payment_id===payment.id));
      if(!list.next_cursor){
        if(matches.length>1)throw Error('provider_reconcile_ambiguous');const row=matches[0];if(!row)return null;
        if(!row.id||row.test!==false||row.amount?.value!==(payment.amount/100).toFixed(2)||row.amount?.currency!==payment.currency)throw Error('provider_reconcile_terms_conflict');
        if(row.status==='succeeded'&&row.paid)return {transactionId:row.id,status:'paid'};
        if(row.status==='canceled'&&!row.paid)return {transactionId:row.id,status:'cancelled'};
        if(row.status==='pending'&&!row.paid&&row.confirmation?.confirmation_url)return {transactionId:row.id,paymentUrl:row.confirmation.confirmation_url,status:'pending'};
        throw Error('provider_reconcile_state_unknown');
      }
      if(list.next_cursor===cursor)throw Error('provider_reconcile_pagination_invalid');cursor=list.next_cursor;
    }
    throw Error('provider_reconcile_limit');
  }

  verifyWebhookSignature(_payload: string | Buffer, _signature: string): boolean {
    // YooKassa does not provide an HMAC signature for this webhook contract.
    // Source verification belongs at the HTTP boundary, where the peer address
    // can be supplied by trusted server plumbing. Never treat payloads as signed.
    return false;
  }

  async parseWebhookEvent(
    payload: string | Buffer,
    _signature: string
  ): Promise<{ transactionId: string; status: PaymentStatus; eventId?: string; rawEvent: unknown }> {
    const bodyStr = typeof payload === 'string' ? payload : payload.toString('utf8');
    const event = JSON.parse(bodyStr);

    let status: PaymentStatus = 'pending';
    if (event.event === 'payment.succeeded') {
      status = 'paid';
    } else if (event.event === 'payment.canceled') {
      status = 'cancelled';
    }

    const transactionId: string = event.object.id;
    // YooKassa event objects use the payment ID as their unique identifier
    return { transactionId, status, eventId: transactionId, rawEvent: event };
  }
}
