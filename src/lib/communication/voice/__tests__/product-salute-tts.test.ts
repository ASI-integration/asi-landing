import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { synthesizeProductSalute } from '../product-salute-tts';
import { transcribeProductCloudWhisper } from '../product-cloud-whisper-stt';
import { transcribeProductSalute } from '../product-salute-stt';
import { productSttPcmToWav } from '../product-stt-audio';
import type { ProductVoiceFinance } from '../paid-provider-admission';
import type { FencedDispatchRequest } from '../global-fenced-dispatch';

const text = 'Здравствуйте, выезд в полдень.';
const audio = new Uint8Array(productSttPcmToWav(Buffer.alloc(3200))).buffer;
const providers = [
  { provider: 'cloudru', model: 'GigaChat/SaluteSpeech', operation: 'tts', run: (finance?: ProductVoiceFinance) => synthesizeProductSalute(text, finance) },
  { provider: 'cloudru', model: 'openai/whisper-large-v3', operation: 'stt', run: (finance?: ProductVoiceFinance) => transcribeProductCloudWhisper(audio, finance) },
  { provider: 'sber', model: 'salutespeech-rest-v1', operation: 'stt', run: (finance?: ProductVoiceFinance) => transcribeProductSalute(audio, finance) },
] as const;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('unexpected network'); }));
  vi.stubEnv('COMM_SALUTESPEECH_TTS_ENABLED', '1');
  vi.stubEnv('COMM_SALUTESPEECH_API_KEY', 'fixture-secret');
  vi.stubEnv('COMM_SALUTESPEECH_VOICE', 'Elena');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function fixture(route: typeof providers[number], maxReservations = 1) {
  const reservations = new Map<string, Record<string, unknown>>();
  const claims = new Set<string>();
  const execute = vi.fn(async (request: FencedDispatchRequest) => ({
    status: 'completed', requestId: request.attempt.requestId,
    requestHash: request.reservation.requestHash, globalReservationId: 'offline-global-grant',
    reservedKopecks: request.minimumGlobalKopecks, wireVersion: request.wireVersion,
    ...(route.operation === 'tts'
      ? { websocketStatus: 'completed', contentType: 'audio/pcm', bytes: new Uint8Array([0, 0]) }
      : { httpStatus: 200, contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(
          route.provider === 'sber' ? { status: 200, result: [{ normalized_text: text }] } : { text, language: 'russian' },
        )) }),
  }));
  function runtime(requestNumber = 1): ProductVoiceFinance {
    const connect = (role: string) => async () => ({
      release() {},
      async query(sql: string, values: unknown[] = []) {
        if (sql === 'SELECT current_user::text AS role') return { command: 'SELECT', rows: [{ role }] };
        if (sql.includes('authorize_once')) {
          const id = String(values[0]);
          if (reservations.has(id) || reservations.size >= maxReservations)
            return { command: 'SELECT', rows: [{ grant_json: '{"allowed":false}' }] };
          const grant = { allowed: true, request_id: id, request_hash: values[3], maximum_micros: 10_000,
            currency: 'RUB', provider: route.provider, model: route.model, operation: route.operation };
          reservations.set(id, grant);
          return { command: 'SELECT', rows: [{ grant_json: JSON.stringify(grant) }] };
        }
        if (sql.includes('claim_committed_dispatch')) {
          const id = String(values[0]);
          const grant = !claims.has(id) && reservations.get(id);
          if (grant) claims.add(id);
          return { command: 'SELECT', rows: [{ grant_json: JSON.stringify(grant || { allowed: false }) }] };
        }
        return { command: sql.split(' ')[0], rows: [] };
      },
    });
    return { requestId: '00000000-0000-4000-8000-' + String(requestNumber).padStart(12, '0'),
      sessionId: '00000000-0000-4000-8000-000000000099', purpose: 'public_onboarding',
      rateId: 'offline-rate', readEngineHold: async () => false,
      acquireAuthorizer: connect('service_role'), acquireExecutor: connect('asi_comm_dispatch_executor'), executeGlobal: execute };
  }
  return { runtime, execute, reservations, claims };
}

describe('product voice finance boundary', () => {
  it.each(providers)('gates $model before network and shares the durable cap across callers', async route => {
    const state = fixture(route);
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', 'YES');
    await expect(route.run(state.runtime())).rejects.toThrow('external_effects_disabled');
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', '');
    await expect(route.run()).rejects.toThrow('PRODUCT_VOICE_FINANCE_UNAVAILABLE');
    const attempts = await Promise.allSettled([route.run(state.runtime()), route.run(state.runtime(2))]);
    expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(state.reservations.size).toBe(1);
    expect(state.execute).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(providers)('keeps $model reservation and dispatch claim after an uncertain response and restart', async route => {
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', '');
    const state = fixture(route, 2);
    state.execute.mockRejectedValueOnce(new Error('lost provider response'));
    await expect(route.run(state.runtime())).rejects.toThrow('provider_result_unknown_no_replay');
    await expect(route.run(state.runtime())).rejects.toThrow('financial_gate_denied');
    expect(state.reservations.size).toBe(1);
    expect(state.claims.size).toBe(1);
    expect(state.execute).toHaveBeenCalledOnce();
  });

  it('blocks on HOLD arriving after reservation', async () => {
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', '');
    const state = fixture(providers[0]);
    const readEngineHold = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(providers[0].run({ ...state.runtime(), readEngineHold })).rejects.toThrow('engine_hold_after_reservation');
    expect(state.reservations.size).toBe(1);
    expect(state.execute).not.toHaveBeenCalled();
  });
});
