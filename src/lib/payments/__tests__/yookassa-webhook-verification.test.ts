import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  getPayment: vi.fn(),
  updatePayment: vi.fn(),
  claim: vi.fn(),
  release: vi.fn(),
  send: vi.fn(),
  notify: vi.fn(),
  transition: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock('@/lib/payments/factory', async () => {
  const { YookassaProvider } = await import('../yookassa');
  return { getProvider: () => new YookassaProvider() };
});
vi.mock('@/lib/payments/db', () => ({
  getPaymentByTransactionId: mocks.getPayment, updatePaymentStatus: mocks.updatePayment,
}));
vi.mock('@/lib/payments/events', () => ({
  claimWebhookEvent: mocks.claim, releaseWebhookEvent: mocks.release,
}));
vi.mock('@/lib/communication/notifications', () => ({ sendPaymentConfirmation: mocks.notify }));
vi.mock('@/lib/telegram', () => ({ sendTelegramMessage: mocks.send }));
vi.mock('@/lib/communication/session-status', () => ({
  SessionStatus: { Paid: 'paid', Cancelled: 'cancelled' },
  transitionSessionStatus: mocks.transition,
}));
vi.mock('@/lib/supabase', () => ({ supabase: { from: mocks.from, rpc: mocks.rpc } }));

import { handleYookassaWebhook } from '../handle-yookassa-webhook';

const id = '2e5b8e96-000f-5000-a000-1c39c811f237';
const actual = (status = 'succeeded') => ({
  id, status, paid: status === 'succeeded', amount: { value: '12.34', currency: 'RUB' },
});
const notification = (event = 'payment.succeeded', object: Record<string, unknown> = actual()) =>
  new Request('http://local/webhook', {
    method: 'POST',
    headers: { 'X-Forwarded-For': '185.71.76.1', Forwarded: 'for=185.71.76.1' },
    body: JSON.stringify({ type: 'notification', event, object }),
  });
const mockApi = (body: unknown, status = 200) =>
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify(body), { status }));
const noMutation = () => {
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.updatePayment).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubEnv('YOOKASSA_ENABLED', 'true');
  vi.stubEnv('YOOKASSA_SHOP_ID', 'fake-shop');
  vi.stubEnv('YOOKASSA_SECRET_KEY', 'fake-key');
  vi.stubEnv('ASI_SYNTHETIC_NO_SEND', '');
  mocks.claim.mockResolvedValue(true);
  mocks.updatePayment.mockResolvedValue(true);
  mocks.getPayment.mockResolvedValue({ id: 'local', provider: 'yookassa', amount: 1234, currency: 'RUB' });
  mocks.from.mockImplementation(() => { throw new Error('Unexpected subscription mutation'); });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('YooKassa authenticated object verification', () => {
  it('uses the fixed authenticated API and ignores forged metadata and amount', async () => {
    mockApi(actual());
    const res = await handleYookassaWebhook(notification('payment.succeeded', {
      ...actual(), metadata: { user_id: 'attacker' }, amount: { value: '999.00', currency: 'USD' },
    }));
    expect(res.status).toBe(200);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch).toHaveBeenCalledWith(
      'https://api.yookassa.ru/v3/payments/' + id,
      expect.objectContaining({ method: 'GET', redirect: 'error', cache: 'no-store',
        headers: expect.objectContaining({ Authorization: 'Basic ' + Buffer.from('fake-shop:fake-key').toString('base64') }) }),
    );
    expect(mocks.claim).toHaveBeenCalledWith('yookassa', id);
    expect(mocks.updatePayment).toHaveBeenCalledWith(id, 'paid');
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('rejects spoofed forwarding headers and malformed object ID without API calls', async () => {
    const res = await handleYookassaWebhook(notification('payment.succeeded', { ...actual(), id: '../other' }));
    expect(res.status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
    noMutation();
  });
  it('rejects a provider status mismatch without consuming the event', async () => {
    mockApi(actual('pending'));
    expect((await handleYookassaWebhook(notification())).status).toBe(403);
    noMutation();
  });
  it('rejects a different payment returned by the API', async () => {
    mockApi({ ...actual(), id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    expect((await handleYookassaWebhook(notification())).status).toBe(403);
    noMutation();
  });
  it('rejects unknown API objects', async () => {
    mockApi({}, 404);
    expect((await handleYookassaWebhook(notification())).status).toBe(403);
    noMutation();
  });
  it('fails closed on provider outage and does not claim', async () => {
    mockApi({}, 503);
    expect((await handleYookassaWebhook(notification())).status).toBe(500);
    noMutation();
  });
  it('leaves non-terminal notifications unclaimed', async () => {
    expect((await handleYookassaWebhook(notification('payment.waiting_for_capture', actual('waiting_for_capture')))).status).toBe(403);
    expect(mocks.fetch).not.toHaveBeenCalled();
    noMutation();
  });
  it('preserves the existing idempotency key and prevents replay writes', async () => {
    mockApi(actual());
    mocks.claim.mockResolvedValue(false);
    expect((await handleYookassaWebhook(notification())).status).toBe(200);
    expect(mocks.claim).toHaveBeenCalledWith('yookassa', id);
    expect(mocks.updatePayment).not.toHaveBeenCalled();
  });
  it('verifies a cancellation against the authoritative canceled object', async () => {
    mockApi(actual('canceled'));
    expect((await handleYookassaWebhook(notification('payment.canceled', actual('canceled')))).status).toBe(200);
    expect(mocks.updatePayment).toHaveBeenCalledWith(id, 'cancelled');
  });
  it('does not trust an API object inconsistent with the local payment amount', async () => {
    mockApi({ ...actual(), amount: { value: '99.99', currency: 'RUB' } });
    expect((await handleYookassaWebhook(notification())).status).toBe(500);
    expect(mocks.updatePayment).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith('yookassa', id);
  });
  it('remains disabled without making an API call', async () => {
    vi.stubEnv('YOOKASSA_ENABLED', 'false');
    expect((await handleYookassaWebhook(notification())).status).toBe(503);
    expect(mocks.fetch).not.toHaveBeenCalled();
    noMutation();
  });
  it('honors the existing synthetic no-send interlock', async () => {
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', 'YES');
    vi.stubEnv('CI', 'false');
    expect((await handleYookassaWebhook(notification())).status).toBe(500);
    expect(mocks.fetch).not.toHaveBeenCalled();
    noMutation();
  });
});

describe('legacy subscription fail closed', () => {
  it.each([false, true])('does not grant legacy entitlement even when provider verifies payment (test=%s)', async (test) => {
    mockApi({...actual(), test, metadata:{user_id:'legacy-user'}});
    expect((await handleYookassaWebhook(notification())).status).toBe(500);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledWith('yookassa',id);
  });
});

describe('unified order webhook', () => {
  const orderId = '10000000-0000-4000-8000-000000000001';
  const payment = () => ({ ...actual(), test:false, metadata:{ plan_code:'asi_global_unified_v1', order_id:orderId, user_id:'ignored' } });
  it('uses the verified order, never legacy subscription writes', async () => {
    mockApi(payment());
    mocks.rpc.mockResolvedValue({data:true,error:null});
    expect((await handleYookassaWebhook(notification())).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('ru_asi_settle_unified_subscription',{
      p_order_id:orderId,p_payment_id:id,p_amount_minor:1234,p_currency:'RUB',p_status:'paid',
    });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('rejects a missing or mismatched server order and releases claim', async () => {
    mockApi(payment());
    mocks.rpc.mockResolvedValue({data:false,error:null});
    expect((await handleYookassaWebhook(notification())).status).toBe(500);
    expect(mocks.release).toHaveBeenCalledWith('yookassa',id);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it('does not grant access from test-mode payments', async () => {
    mockApi({...payment(),test:true});
    expect((await handleYookassaWebhook(notification())).status).toBe(500);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
