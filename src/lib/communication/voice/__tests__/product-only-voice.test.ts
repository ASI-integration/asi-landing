import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindProductOnlyVoiceFinance, dispatchProductVoiceAttempt, type ProductVoiceTransports } from '../paid-provider-admission';
import { transcribeProductCloudWhisper } from '../product-cloud-whisper-stt';
import { transcribeProductSalute } from '../product-salute-stt';
import { synthesizeProductSalute } from '../product-salute-tts';
import { productSttPcmToWav } from '../product-stt-audio';
import { reservePublicSttAttempt } from '../public-stt-budget';

const audio = new Uint8Array(productSttPcmToWav(Buffer.alloc(3200))).buffer;
const text = 'Здравствуйте, выезд в полдень.';
const routes = {
  cloudWhisper: { provider: 'cloudru', model: 'openai/whisper-large-v3', operation: 'stt', run: (f: Runtime) => transcribeProductCloudWhisper(audio, f) },
  saluteStt: { provider: 'sber', model: 'salutespeech-rest-v1', operation: 'stt', run: (f: Runtime) => transcribeProductSalute(audio, f) },
  saluteTts: { provider: 'cloudru', model: 'GigaChat/SaluteSpeech', operation: 'tts', run: (f: Runtime) => synthesizeProductSalute(text, f) },
} as const;
type Runtime = ReturnType<typeof bindProductOnlyVoiceFinance>;
type Route = keyof typeof routes;
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
let quotaRoot: string;
beforeEach(() => {
  // The only transports in this suite are the in-process fixture adapters.
  vi.stubEnv('ASI_SYNTHETIC_NO_SEND', '');
  quotaRoot = mkdtempSync(join(tmpdir(), 'product-voice-quota-'));
});
afterEach(() => { rmSync(quotaRoot, { recursive: true, force: true }); vi.unstubAllEnvs(); });

function fixture() {
  const events: string[] = [];
  const charged = new Map<string, Record<string, unknown>>();
  const claimed = new Set<string>();
  const policy = { hold: false, holdAtClaim: false, tariff: true, cap: 100, loseCommit: '', loseResponse: false };
  const roles = { authorizer: 'service_role', executor: 'asi_comm_dispatch_executor' };
  const connect = (role: keyof typeof roles) => async () => {
    let commit: (() => void) | undefined;
    return {
      release() {},
      async query(sql: string, values: unknown[] = []) {
        if (sql.includes('current_user')) return { command: 'SELECT', rows: [{ role: roles[role] }] };
        const key = String(values[0]);
        let grant = { allowed: false } as Record<string, unknown>;
        if (sql.includes('authorize_once')) {
          const route = routes[values[2] as Route];
          // Fixture-only rate of 10 micros per reservation.
          if (!policy.hold && policy.tariff && route && values[1] === id(99) && values[4] === 'public_onboarding' &&
              !charged.has(key) && charged.size * 10 + 10 <= policy.cap) {
            grant = { allowed: true, request_id: key, request_hash: values[3], maximum_micros: 10,
              currency: 'RUB', provider: route.provider, model: route.model, operation: route.operation };
            // Serialize pending authorizations as the real DB gate lock does.
            charged.set(key, grant);
            commit = () => { events.push('authorization committed'); };
          }
        } else if (sql.includes('claim_committed_dispatch')) {
          const row = charged.get(key);
          if (!policy.hold && !policy.holdAtClaim && policy.tariff && charged.size * 10 <= policy.cap &&
              row && !claimed.has(key) &&
              [row.request_hash, row.provider, row.model, row.operation, row.maximum_micros].every((v, i) => v === values[i + 1])) {
            grant = row;
            commit = () => { claimed.add(key); events.push('claim committed'); };
          }
        } else {
          if (sql === 'COMMIT' && commit) {
            commit();
            if (policy.loseCommit === role) throw new Error('simulated lost COMMIT response');
          }
          return { command: sql.split(' ')[0], rows: [] };
        }
        return { command: 'SELECT', rows: [{ grant_json: JSON.stringify(grant) }] };
      },
    };
  };
  const json = (body: object) => ({ status: 200, contentType: 'application/json',
    bytes: new TextEncoder().encode(JSON.stringify(body)) });
  const transports: ProductVoiceTransports = {
    async cloudWhisper(wire) {
      events.push('Whisper POST');
      expect(wire.endpoint).toBe('https://foundation-models.api.cloud.ru/v1/audio/transcriptions');
      expect((wire.body as FormData).get('model')).toBe('openai/whisper-large-v3');
      if (policy.loseResponse) throw new Error('simulated unknown response');
      return json({ text, language: 'russian' });
    },
    async saluteStt(wire) {
      events.push('Sber OAuth', 'Sber recognize');
      expect(wire.endpoint).toBe('https://smartspeech.sber.ru/rest/v1/speech:recognize');
      expect((wire.body as Blob).size).toBe(3200);
      if (policy.loseResponse) throw new Error('simulated unknown response');
      return json({ status: 200, result: [{ normalized_text: text }] });
    },
    async *saluteTts(wire) {
      events.push('Cloud.ru WSS Upgrade', 'Cloud.ru WSS event');
      expect(wire.endpoint).toBe('wss://foundation-models.api.cloud.ru/v1/realtime');
      expect(JSON.parse(wire.payload).response.audio.output.voice).toBe('Bab-Debate');
      if (policy.loseResponse) throw new Error('simulated unknown response');
      yield '{"type":"response.output_audio.delta","delta":"AAA="}';
      yield '{"type":"response.done","response":{"status":"completed"}}';
    },
  };
  function bind(rateId: Route, n = 1, root = quotaRoot, sessionId = id(99)) {
    return bindProductOnlyVoiceFinance({
      acquireAuthorizer: connect('authorizer'), acquireExecutor: connect('executor'), quotaRoot: root, transports,
    }, { requestId: id(n), sessionId, rateId });
  }
  return { bind, policy, roles, charged, claimed, events };
}

describe('product-only dispatch', () => {
  it.each([
    ['cloudWhisper', ['Whisper POST']],
    ['saluteStt', ['Sber OAuth', 'Sber recognize']],
    ['saluteTts', ['Cloud.ru WSS Upgrade', 'Cloud.ru WSS event']],
  ] as const)('executes %s only after both commits, then refuses replay', async (route, physical) => {
    const f = fixture();
    const value = await routes[route].run(f.bind(route));
    if (route === 'saluteTts') expect(Buffer.from(value as ArrayBuffer).subarray(0, 4).toString()).toBe('RIFF');
    if (route === 'saluteStt') expect(value).toBe(text);
    if (route === 'cloudWhisper') expect(value).toMatchObject({ text, language: 'ru' });
    await expect(routes[route].run(f.bind(route))).rejects.toThrow('financial_gate_denied');
    expect(f.events).toEqual(['authorization committed', 'claim committed', ...physical]);
  });

  it.each(Object.keys(routes) as Route[])('retains the charge and claim when %s loses the provider response', async route => {
    const f = fixture();
    f.policy.loseResponse = true;
    await expect(routes[route].run(f.bind(route))).rejects.toThrow('provider_result_unknown_no_replay');
    const events = [...f.events];
    await expect(routes[route].run(f.bind(route))).rejects.toThrow('financial_gate_denied');
    expect(f.charged.size).toBe(1);
    expect(f.claimed.size).toBe(1);
    expect(f.events).toEqual(events);
  });

  it.each(['authorizer', 'executor'])('denies wire I/O after ambiguous %s COMMIT', async role => {
    const f = fixture();
    f.policy.loseCommit = role;
    await expect(routes.saluteStt.run(f.bind('saluteStt'))).rejects.toThrow('unknown_no_replay');
    await expect(routes.saluteStt.run(f.bind('saluteStt'))).rejects.toThrow('financial_gate_denied');
    expect(f.events).toEqual(role === 'authorizer' ? ['authorization committed'] : ['authorization committed', 'claim committed']);
  });

  it('denies forged scope, invalid input and a mismatched provider tariff', async () => {
    const f = fixture();
    await expect(routes.cloudWhisper.run({ scope: 'product_only' } as unknown as Runtime)).rejects.toThrow('PRODUCT_VOICE_FINANCE_UNAVAILABLE');
    await expect(routes.cloudWhisper.run({ ...f.bind('cloudWhisper') } as Runtime)).rejects.toThrow('PRODUCT_VOICE_FINANCE_UNAVAILABLE');
    await expect(transcribeProductCloudWhisper(new ArrayBuffer(2097153), f.bind('cloudWhisper'))).rejects.toThrow('PRODUCT_STT_AUDIO_INVALID');
    await expect(dispatchProductVoiceAttempt('test', f.bind('cloudWhisper'), {
      provider: 'openai', model: 'whisper-1', operation: 'stt', inputUnits: 1, outputUnits: 0, payload: '{}',
    })).rejects.toThrow('PROVIDER_WIRE_CONTRACT_REJECTED');
    expect(f.events).toEqual([]);
    await expect(routes.cloudWhisper.run(f.bind('saluteStt'))).rejects.toThrow('grant_binding_mismatch');
    expect(f.events).toEqual(['authorization committed']);
  });

  it.each(['hold', 'holdAtClaim', 'tariff', 'cap'] as const)('denies dispatch under product %s policy', async policy => {
    const f = fixture();
    if (policy === 'tariff') f.policy.tariff = false;
    else if (policy === 'cap') f.policy.cap = 0;
    else f.policy[policy] = true;
    await expect(routes.saluteTts.run(f.bind('saluteTts'))).rejects.toThrow();
    expect(f.claimed.size).toBe(0);
    expect(f.events).toEqual(policy === 'holdAtClaim' ? ['authorization committed'] : []);
  });

  it('fails closed without a provisioned session, executor role or quota root', async () => {
    const f = fixture();
    await expect(routes.saluteStt.run(f.bind('saluteStt', 1, quotaRoot, id(100)))).rejects.toThrow('financial_gate_denied');
    await expect(routes.saluteStt.run(f.bind('saluteStt', 2, join(quotaRoot, 'missing')))).rejects.toThrow('unknown_no_replay');
    f.roles.executor = 'postgres';
    await expect(routes.saluteStt.run(f.bind('saluteStt', 3))).rejects.toThrow('unknown_no_replay');
    expect(f.events).toEqual(['authorization committed', 'authorization committed']);
  });

  it('shares eight durable UTC slots across transports and reconstructed bindings', async () => {
    const f = fixture();
    const keys = Object.keys(routes) as Route[];
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => {
      const route = keys[i % keys.length];
      return routes[route].run(f.bind(route, i + 1));
    }));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(8);
    expect(f.charged.size).toBe(10);
    expect(f.claimed.size).toBe(8);
    expect(reservePublicSttAttempt(quotaRoot)).toBe('limit');
    expect(reservePublicSttAttempt(quotaRoot, new Date(Date.now() + 86400000))).toBe('allowed');
  });

  it('serializes stable logical IDs and the money cap independently of quota', async () => {
    const f = fixture();
    f.policy.cap = 10;
    const results = await Promise.allSettled([
      routes.cloudWhisper.run(f.bind('cloudWhisper')),
      routes.cloudWhisper.run(f.bind('cloudWhisper')),
      routes.saluteStt.run(f.bind('saluteStt', 2)),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(f.charged.size).toBe(1);
    expect(f.claimed.size).toBe(1);
    expect(Array.from({ length: 8 }, () => reservePublicSttAttempt(quotaRoot))).toEqual([
      'allowed', 'allowed', 'allowed', 'allowed', 'allowed', 'allowed', 'allowed', 'limit',
    ]);
  });

  it('honors no-send even with a valid product capability', async () => {
    const f = fixture();
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', 'YES');
    await expect(routes.saluteStt.run(f.bind('saluteStt'))).rejects.toThrow('external_effects_disabled');
    expect(f.events).toEqual([]);
  });
});
