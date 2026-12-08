import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendPaymentConfirmation } from '@/lib/communication/notifications';
import { _resetEventLogs } from '../events';
import { _setPaymentsSupabaseForTesting } from '../supabase';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@/lib/telegram', () => ({ replyToTelegram: send }));

const payment = { paymentId: 'offline-payment', chatId: 123, amount: 100, currency: 'RUB' };
const markers = new Set<string>();
let failWrite = false;

beforeEach(() => {
  markers.clear();
  failWrite = false;
  send.mockReset();
  _resetEventLogs();
  // Telegram is stubbed above and the suite runs with OS-level network denial.
  vi.stubEnv('ASI_SYNTHETIC_NO_SEND', '');
  _setPaymentsSupabaseForTesting({
    from: () => ({
      insert: async ({ dedupe_key }: { dedupe_key: string }) => {
        if (markers.has(dedupe_key)) return { error: { code: '23505' } };
        if (failWrite && dedupe_key.startsWith('webhook:')) return { error: { message: 'write failed' } };
        markers.add(dedupe_key);
        return { error: null };
      },
      select: () => ({
        eq: (_column: string, key: string) => ({
          maybeSingle: async () => ({ data: markers.has(key) ? { dedupe_key: key } : null, error: null }),
        }),
      }),
    }),
  } as unknown as NonNullable<Parameters<typeof _setPaymentsSupabaseForTesting>[0]>);
});

afterEach(() => {
  _setPaymentsSupabaseForTesting(undefined);
  vi.unstubAllEnvs();
});

it('keeps a claim from a previous process unresolved without attempting delivery', async () => {
  markers.add('confirmation:' + payment.paymentId);
  expect(await sendPaymentConfirmation(payment)).toBe('unresolved');
  expect(send).not.toHaveBeenCalled();
});

it('keeps a concurrent duplicate unresolved until delivery has durable evidence', async () => {
  let complete!: (result: boolean) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  send.mockImplementation(() => new Promise<boolean>(resolve => {
    complete = resolve;
    entered();
  }));
  const first = sendPaymentConfirmation(payment);
  await started;
  expect(await sendPaymentConfirmation(payment)).toBe('unresolved');
  complete(true);
  expect(await first).toBe('sent');
  _resetEventLogs();
  expect(await sendPaymentConfirmation(payment)).toBe('sent');
  expect(send).toHaveBeenCalledOnce();
});

it('keeps an ambiguous transport result or a lost completion write from causing a resend', async () => {
  send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await sendPaymentConfirmation(payment)).toBe('unresolved');
  expect(await sendPaymentConfirmation(payment)).toBe('unresolved');

  const other = { ...payment, paymentId: 'second-offline-payment' };
  failWrite = true;
  await expect(sendPaymentConfirmation(other)).rejects.toThrow('write failed');
  _resetEventLogs();
  failWrite = false;
  expect(await sendPaymentConfirmation(other)).toBe('unresolved');
  expect(send).toHaveBeenCalledTimes(2);
});
