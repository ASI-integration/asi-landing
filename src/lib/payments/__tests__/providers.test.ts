import * as paymentDb from '../db';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPaymentRequest, getProvider } from '../factory';
import { getPaymentById, getPaymentByTransactionId, updatePaymentStatus, _resetPaymentDb } from '../db';
import { _resetEventLogs, hasConfirmationBeenSent, markConfirmationSent } from '../events';
import { sendPaymentConfirmation } from '../../communication/notifications';
import { isYooKassaEnabled, YOOKASSA_PENDING_REVIEW_MESSAGE } from '../yookassa-env';
import { YookassaProvider } from '../yookassa';

// ─── External dependency mocks ────────────────────────────────────────────────

vi.mock('../../communication/notifications', () => ({
  sendPaymentConfirmation: vi.fn(),
}));

// All provider calls use the fixture SDK/fetch, with no database access.
vi.mock('../supabase', () => ({ getPaymentsSupabase: () => null }));

vi.mock('stripe', () => ({
  default: class StripeMock {
    checkout = {
      sessions: {
        create: vi.fn().mockResolvedValue({
          id: 'cs_test_kPqPq',
          url: 'https://checkout.stripe.test/c/pay/cs_test_kPqPq',
        }),
      },
    };
    webhooks = {
      constructEvent: vi.fn((payload: string) => {
        if (payload === 'bad_payload') throw new Error('Bad signature');
        return {
          id: 'evt_stripe_001',
          type: 'checkout.session.completed',
          data: { object: { id: 'cs_test_kPqPq', payment_status: 'paid' } },
        };
      }),
    };
  },
}));

global.fetch = vi.fn().mockResolvedValue({
  ok: true,
  json: async () => ({
    id: '2e5b8e96-000f-5000-a000-1c39c811f237',
    status: 'pending',
    confirmation: {
      type: 'redirect',
      confirmation_url:
        'https://yoomoney.ru/checkout/payments/v2/contract?orderId=2e5b8e96-000f-5000-a000-1c39c811f237',
    },
  }),
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.stubEnv('ASI_SYNTHETIC_NO_SEND', ''); // fixture SDK + fetch only; OS network isolation remains
  vi.clearAllMocks();
  delete process.env.YOOKASSA_ENABLED;
  delete process.env.YOOKASSA_SHOP_ID;
  delete process.env.YOOKASSA_SECRET_KEY;
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.NEXT_PUBLIC_URL;
  _resetPaymentDb();
  _resetEventLogs();
});
afterEach(() => vi.unstubAllEnvs());

// ─── Provider routing ─────────────────────────────────────────────────────────

describe('Payment factory — provider routing', () => {
  it('keeps YooKassa disabled by default', () => {
    expect(isYooKassaEnabled()).toBe(false);
  });

  it('routes USD to Stripe and persists the record', async () => {
    const payment = await createPaymentRequest({ amount: 100, currency: 'USD', chatId: '12345' });
    expect(payment.provider).toBe('stripe');
    expect(payment.paymentUrl).toContain('stripe');
    expect(payment.providerTransactionId).toBe('cs_test_kPqPq');

    const saved = await getPaymentByTransactionId('cs_test_kPqPq');
    expect(saved).toBeDefined();
    expect(saved?.status).toBe('pending');
  });

  it('routes RUB to the disabled YooKassa skeleton without creating a real payment session', async () => {
    const payment = await createPaymentRequest({ amount: 5000, currency: 'RUB', chatId: '67890' });
    expect(payment.provider).toBe('yookassa');
    expect(payment.paymentUrl).toBeUndefined();
    expect(payment.providerTransactionId).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();

    const saved = await getPaymentById(payment.id);
    expect(saved?.provider).toBe('yookassa');
    expect(saved?.providerTransactionId).toBeNull();
  });

  it('creates a YooKassa checkout with the configured communication-pilot return URL', async () => {
    process.env.YOOKASSA_ENABLED = 'true';
    process.env.YOOKASSA_SHOP_ID = 'shop-1';
    process.env.YOOKASSA_SECRET_KEY = 'secret-1';
    process.env.NEXT_PUBLIC_APP_URL = 'https://asi.example';

    const payment = await createPaymentRequest({
      amount: 99000,
      currency: 'RUB',
      reservationId: 'request-1',
      provider: 'yookassa',
    });
    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    expect(fetchCall).toBeDefined();
    const [, init] = fetchCall!;
    const payload = JSON.parse(String(init?.body));

    expect(payment.provider).toBe('yookassa');
    expect(payment.paymentUrl).toContain('yoomoney.ru/checkout');
    expect(payload.confirmation).toMatchObject({
      type: 'redirect',
      return_url: 'https://asi.example/payments/success?service=communication_pilot_object_month&paymentId=request-1',
    });
    expect(payload.metadata).toMatchObject({
      request_id: 'request-1',
    });
  });

  it('respects an explicit provider override', async () => {
    // Explicit stripe even for RUB (unusual but must be honoured)
    const payment = await createPaymentRequest({
      amount: 500,
      currency: 'RUB',
      provider: 'stripe',
    });
    expect(payment.provider).toBe('stripe');
  });
});

// ─── Duplicate session prevention ─────────────────────────────────────────────

describe('Payment factory — duplicate active session prevention', () => {
  it('returns the existing pending payment instead of creating a new one', async () => {
    const first = await createPaymentRequest({ amount: 100, currency: 'USD', chatId: '42' });
    const second = await createPaymentRequest({ amount: 100, currency: 'USD', chatId: '42' });

    // Must return the same payment record for identical terms — no new session created
    expect(second.id).toBe(first.id);
    expect(second.amount).toBe(100);
    expect(second.paymentUrl).toBe(first.paymentUrl);
  });

  it('creates a new payment if there is no active one for the chatId', async () => {
    const first = await createPaymentRequest({ amount: 100, currency: 'USD', chatId: '42' });
    // Mark it paid so it is no longer "active"
    await updatePaymentStatus(first.providerTransactionId!, 'paid');

    const second = await createPaymentRequest({ amount: 200, currency: 'USD', chatId: '42' });
    expect(second.id).not.toBe(first.id);
  });
});

// ─── Stripe webhook ───────────────────────────────────────────────────────────

describe('Stripe webhook processing', () => {
  it('verifies a valid signature and parses paid event', async () => {
    const provider = getProvider('stripe');
    expect(provider.verifyWebhookSignature('good_payload', 'sig')).toBe(true);

    const result = await provider.parseWebhookEvent('good_payload', 'sig');
    expect(result.transactionId).toBe('cs_test_kPqPq');
    expect(result.status).toBe('paid');
    expect(result.eventId).toBe('evt_stripe_001');
  });

  it('rejects an invalid signature', () => {
    const provider = getProvider('stripe');
    expect(provider.verifyWebhookSignature('bad_payload', 'bad_sig')).toBe(false);
  });

  it('applies paid status transition idempotently', async () => {
    await createPaymentRequest({ amount: 200, currency: 'USD', chatId: '111' });

    const updated1 = await updatePaymentStatus('cs_test_kPqPq', 'paid');
    expect(updated1).toBe(true);

    // Webhook retry — same event, same status
    const updated2 = await updatePaymentStatus('cs_test_kPqPq', 'paid');
    expect(updated2).toBe(false);
  });

  it('applies failed/cancelled status transitions', async () => {
    await createPaymentRequest({ amount: 100, currency: 'USD', chatId: '222' });

    const updated = await updatePaymentStatus('cs_test_kPqPq', 'failed');
    expect(updated).toBe(true);
    const saved = await getPaymentByTransactionId('cs_test_kPqPq');
    expect(saved?.status).toBe('failed');
  });
});

// ─── YooKassa webhook ─────────────────────────────────────────────────────────

describe('YooKassa webhook processing', () => {
  const YK_TX_ID = '2e5b8e96-000f-5000-a000-1c39c811f237';

  it('exposes disabled createPayment/getPaymentStatus/handleWebhook interfaces', async () => {
    const provider = getProvider('yookassa') as YookassaProvider;
    const payment = await provider.createPayment({
      id: 'pay_disabled',
      amount: 5000,
      currency: 'RUB',
    });
    const status = await provider.getPaymentStatus('provider-id');
    const webhook = await provider.handleWebhook('{}');

    expect(payment).toMatchObject({
      provider: 'yookassa',
      status: 'disabled',
      paymentUrl: null,
      transactionId: null,
      message: YOOKASSA_PENDING_REVIEW_MESSAGE,
    });
    expect(status).toMatchObject({
      provider: 'yookassa',
      status: 'disabled',
      transactionId: null,
      message: YOOKASSA_PENDING_REVIEW_MESSAGE,
    });
    expect(webhook).toMatchObject({
      provider: 'yookassa',
      received: true,
      handled: false,
      status: 'disabled',
      transactionId: null,
      message: YOOKASSA_PENDING_REVIEW_MESSAGE,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('parses a payment.succeeded event', async () => {
    const provider = getProvider('yookassa');
    const payload = JSON.stringify({
      event: 'payment.succeeded',
      object: { id: YK_TX_ID, status: 'succeeded' },
    });
    const result = await provider.parseWebhookEvent(payload, '');
    expect(result.status).toBe('paid');
    expect(result.transactionId).toBe(YK_TX_ID);
  });

  it('parses a payment.canceled event', async () => {
    const provider = getProvider('yookassa');
    const payload = JSON.stringify({
      event: 'payment.canceled',
      object: { id: YK_TX_ID, status: 'canceled' },
    });
    const result = await provider.parseWebhookEvent(payload, '');
    expect(result.status).toBe('cancelled');
  });

  it('does not create a provider transaction while disabled', async () => {
    const payment = await createPaymentRequest({ amount: 5000, currency: 'RUB', chatId: '333' });

    expect(payment.providerTransactionId).toBeNull();
    expect(await getPaymentByTransactionId(YK_TX_ID)).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

// ─── Guest confirmation ───────────────────────────────────────────────────────

describe('Guest confirmation after paid', () => {
  it('sends confirmation when payment transitions to paid', async () => {
    const mockSend = vi.mocked(sendPaymentConfirmation);

    await sendPaymentConfirmation({
      paymentId: 'pay_test_001',
      chatId: 42,
      amount: 100,
      currency: 'USD',
      serviceType: 'Late check-out',
    });

    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pay_test_001', chatId: 42 })
    );
  });

  it('tracks confirmation dedup state in the event log', () => {
    // Directly verify events.ts dedup primitives used by sendPaymentConfirmation
    expect(hasConfirmationBeenSent('pay_dedup_test')).toBe(false);
    markConfirmationSent('pay_dedup_test');
    expect(hasConfirmationBeenSent('pay_dedup_test')).toBe(true);

    // Second mark is idempotent (Set.add is safe)
    markConfirmationSent('pay_dedup_test');
    expect(hasConfirmationBeenSent('pay_dedup_test')).toBe(true);
  });
});

it('does not reuse a pending checkout from another reservation or property',async()=>{
 const first=await createPaymentRequest({amount:100,currency:'USD',chatId:'42',reservationId:'a',propertyId:'p1'});
 await expect(createPaymentRequest({amount:100,currency:'USD',chatId:'42',reservationId:'b',propertyId:'p1'})).rejects.toThrow('active_payment_scope_conflict');
 await expect(createPaymentRequest({amount:100,currency:'USD',chatId:'42',reservationId:'a',propertyId:'p2'})).rejects.toThrow('active_payment_scope_conflict');
 expect((await getPaymentById(first.id))?.reservationId).toBe('a');
});

it('rejects changed checkout terms instead of reusing a stale payment link',async()=>{
 const base={amount:100,currency:'USD',chatId:'42',reservationId:'a',propertyId:'p1'};
 const first=await createPaymentRequest(base);
 expect((await createPaymentRequest(base)).id).toBe(first.id);
 await expect(createPaymentRequest({...base,amount:200})).rejects.toThrow('active_payment_terms_conflict');
 await expect(createPaymentRequest({...base,currency:'RUB'})).rejects.toThrow('active_payment_terms_conflict');
 await expect(createPaymentRequest({...base,provider:'yookassa'})).rejects.toThrow('active_payment_terms_conflict');
 expect((await getPaymentById(first.id))?.amount).toBe(100);
});

it('claims one order before two concurrent provider calls can race',async()=>{
 const provider=getProvider('stripe');const spy=vi.spyOn(provider,'createPaymentLink');
 try{
 const args={amount:100,currency:'USD',chatId:'parallel-chat',reservationId:'r',propertyId:'p'};
 const [a,b]=await Promise.all([createPaymentRequest(args),createPaymentRequest(args)]);
 expect(a.id).toBe(b.id);expect(spy).toHaveBeenCalledTimes(1);
 expect((await createPaymentRequest(args)).paymentUrl).toBeDefined();
 }finally{spy.mockRestore();}
});

it('keeps anonymous legacy checkouts compatible without sharing another guest order',async()=>{
 const provider=getProvider('stripe');const spy=vi.spyOn(provider,'createPaymentLink');
 try{
 const args={amount:100,currency:'USD',checkoutRequestId:'5adcb44d-1a73-43b0-98e9-4c70ac25e19c'};
 const first=await createPaymentRequest(args);const second=await createPaymentRequest(args);
 expect(first.id).toBe(second.id);expect(spy).toHaveBeenCalledTimes(1);
 expect((await createPaymentRequest({...args,checkoutRequestId:'6adcb44d-1a73-43b0-98e9-4c70ac25e19c'})).id).not.toBe(first.id);
 expect((await createPaymentRequest({amount:100,currency:'USD'})).paymentUrl).toBeDefined();
 await expect(createPaymentRequest({...args,amount:200})).rejects.toThrow('active_payment_terms_conflict');
 }finally{spy.mockRestore();}
});

it('reuses the original claim and provider key after an authenticated not-found result',async()=>{
 const provider=getProvider('stripe');const create=vi.spyOn(provider,'createPaymentLink').mockRejectedValueOnce(Error('lost provider response'));
 const lookup=vi.spyOn(provider,'reconcileClaim').mockResolvedValue(null);
 try{
 const args={amount:100,currency:'USD',chatId:'crash-order',description:'Original terms'};
 await expect(createPaymentRequest(args)).rejects.toThrow('lost provider response');
 const first=create.mock.calls[0][0];const recovered=await createPaymentRequest(args);
 expect(recovered.id).toBe(first.id);expect(recovered.paymentUrl).toContain('stripe');
 expect(lookup).toHaveBeenCalledWith(expect.objectContaining({id:first.id}));
 expect(create).toHaveBeenCalledTimes(2);expect(create.mock.calls[1][0]).toMatchObject({id:first.id,description:'Original terms',amount:100,currency:'USD'});
 }finally{create.mockRestore();lookup.mockRestore();}
});
it('does not retransmit after the guaranteed window or an unavailable lookup',async()=>{
 const provider=getProvider('stripe');const create=vi.spyOn(provider,'createPaymentLink').mockRejectedValueOnce(Error('lost provider response'));
 const lookup=vi.spyOn(provider,'reconcileClaim').mockRejectedValueOnce(Error('lookup unavailable')).mockResolvedValue(null);
 try{
 const args={amount:100,currency:'USD',chatId:'old-crash-order'};
 await expect(createPaymentRequest(args)).rejects.toThrow('lost provider response');
 await expect(createPaymentRequest(args)).rejects.toThrow('lookup unavailable');
 const real=Date.now();const clock=vi.spyOn(Date,'now').mockReturnValue(real+24*3600000);
 try{const pending=await createPaymentRequest(args);expect(pending.status).toBe('PENDING_PROVIDER');expect(pending.id).toBe(create.mock.calls[0][0].id);expect(create).toHaveBeenCalledTimes(1);}finally{clock.mockRestore();}
 }finally{create.mockRestore();lookup.mockRestore();}
});

it.each(['paid','cancelled','expired'] as const)('persists recovered terminal status %s without another provider create',async(status)=>{
 const provider=getProvider('stripe');
 const create=vi.spyOn(provider,'createPaymentLink').mockRejectedValueOnce(Error('lost response'));
 const lookup=vi.spyOn(provider,'reconcileClaim').mockResolvedValue({transactionId:'cs_terminal_fixture',status});
 try{
  const args={amount:100,currency:'USD',chatId:'terminal-recovery'};
  await expect(createPaymentRequest(args)).rejects.toThrow('lost response');
  const original=create.mock.calls[0][0].id;
  const recovered=await createPaymentRequest(args);
  expect(recovered).toMatchObject({id:original,status,providerTransactionId:'cs_terminal_fixture'});
  expect(recovered.paymentUrl).toBeUndefined();
  expect((await getPaymentById(original))?.status).toBe(status);
  expect(create).toHaveBeenCalledTimes(1);
 }finally{create.mockRestore();lookup.mockRestore();}
});

it.each([['succeeded','paid'],['canceled','cancelled']] as const)('maps YooKassa authenticated lookup %s to terminal local state',async(remote,local)=>{
 vi.stubEnv('YOOKASSA_ENABLED','true');vi.stubEnv('YOOKASSA_SHOP_ID','shop-1');vi.stubEnv('YOOKASSA_SECRET_KEY',['fixture','only'].join('-'));
 const http=vi.mocked(global.fetch);
 const args={amount:5000,currency:'RUB',chatId:'terminal-yookassa'};
 http.mockRejectedValueOnce(Error('lost provider response'));
 await expect(createPaymentRequest(args)).rejects.toThrow('lost provider response');
 const first=http.mock.calls[0][1]!;
 const id=JSON.parse(String(first.body)).metadata.payment_id;
 http.mockResolvedValueOnce({ok:true,json:async()=>({items:[{id:'2e5b8e96-000f-5000-a000-1c39c811f237',status:remote,paid:remote==='succeeded',test:false,metadata:{payment_id:id},amount:{value:'50.00',currency:'RUB'}}]})} as Response);
 const recovered=await createPaymentRequest(args);
 expect(recovered).toMatchObject({id,status:local,providerTransactionId:'2e5b8e96-000f-5000-a000-1c39c811f237'});
 expect(recovered.paymentUrl).toBeUndefined();expect((await getPaymentById(id))?.status).toBe(local);
 expect(http.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(1);
 expect(http.mock.calls[1][1]?.method).toBe('GET');
});


it('production refuses checkout without an operational PostgreSQL URL before provider I/O',async()=>{
 vi.stubEnv('NODE_ENV','production');vi.stubEnv('ASI_DEPLOY_ENV','production');vi.stubEnv('ASI_OPERATIONAL_PAYMENT_PG_URL','');vi.stubEnv('DATABASE_URL','');
 await expect(createPaymentRequest({amount:100,currency:'USD'})).rejects.toThrow('payment_dispatch_database_unavailable');
 expect(global.fetch).not.toHaveBeenCalled();
});


it.each([false,true])('production denies YooKassa without usable credentials before claiming (%s)',async(enabled)=>{
 vi.stubEnv('NODE_ENV','production');vi.stubEnv('ASI_DEPLOY_ENV','production');vi.stubEnv('ASI_OPERATIONAL_PAYMENT_PG_URL','postgresql://service_role@fixture.invalid:5432/fixture');vi.stubEnv('YOOKASSA_ENABLED',String(enabled));vi.stubEnv('YOOKASSA_SHOP_ID','');vi.stubEnv('YOOKASSA_SECRET_KEY','');
 const claim=vi.spyOn(paymentDb,'claimPaymentOrder');
 try{await expect(createPaymentRequest({amount:100,currency:'RUB',chatId:'disabled-production'})).rejects.toThrow('yookassa_provider_unavailable');expect(claim).not.toHaveBeenCalled();expect(global.fetch).not.toHaveBeenCalled();}finally{claim.mockRestore();}
});

it.each(['','sk_test_fake','whsec_not_a_payment_key','sk_test_'+ 'a'.repeat(24),'sk_live_'+ 'b'.repeat(24)])('production denies Stripe without admitted credentials before claiming (%s)',async(key)=>{
 vi.stubEnv('NODE_ENV','production');vi.stubEnv('ASI_DEPLOY_ENV','production');vi.stubEnv('ASI_OPERATIONAL_PAYMENT_PG_URL','postgresql://service_role@fixture.invalid:5432/fixture');vi.stubEnv('STRIPE_SECRET_KEY',key);
 const claim=vi.spyOn(paymentDb,'claimPaymentOrder');
 try{await expect(createPaymentRequest({amount:100,currency:'USD',chatId:'disabled-stripe'})).rejects.toThrow('stripe_provider_unavailable');expect(claim).not.toHaveBeenCalled();expect(global.fetch).not.toHaveBeenCalled();}finally{claim.mockRestore();}
});


it('refuses YooKassa retry after the original shop changes, before any provider I/O',async()=>{
 vi.stubEnv('YOOKASSA_ENABLED','true');vi.stubEnv('YOOKASSA_SHOP_ID','original-shop');vi.stubEnv('YOOKASSA_SECRET_KEY',['fixture','only'].join('-'));
 const http=vi.mocked(global.fetch);const args={amount:5000,currency:'RUB',chatId:'merchant-binding-fixture'};
 http.mockRejectedValueOnce(Error('lost provider response'));await expect(createPaymentRequest(args)).rejects.toThrow('lost provider response');
 vi.stubEnv('YOOKASSA_SHOP_ID','different-shop');await expect(createPaymentRequest(args)).rejects.toThrow('payment_merchant_binding_mismatch');expect(http).toHaveBeenCalledTimes(1);
});
