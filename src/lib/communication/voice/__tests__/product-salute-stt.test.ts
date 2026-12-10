import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareProviderWire } from '../provider-wire-contract';
import { normalizeProductSttPcm } from '../product-stt-audio';
function wav(seconds:number):ArrayBuffer {
  const b=Buffer.alloc(44+seconds*32000);b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return new Uint8Array(b).buffer;
}
const fixture=Buffer.from('test:example').toString('base64');
const http=vi.fn();
beforeEach(()=>{
  vi.resetModules();http.mockReset();vi.stubEnv('ASI_SYNTHETIC_NO_SEND','');vi.stubGlobal('fetch',http);
  vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED','1');vi.stubEnv('SALUTESPEECH_CLIENT_CREDENTIALS',fixture);vi.stubEnv('SALUTESPEECH_SCOPE','SALUTE_SPEECH_CORP');
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
async function run(seconds=3){const {transcribeWithConfiguredStt}=await import('../stt');return transcribeWithConfiguredStt({audioBuffer:wav(seconds),filename:'test.wav'});}
describe('product SaluteSpeech STT offline', () => {
  it('synthetic interlock denies OAuth and STT', async () => {
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', 'YES');
    expect((await run()).ok).toBe(false);
    expect(http).not.toHaveBeenCalled();
  });
  it('denies configured recognition without a fenced OAuth executor', async () => {
    expect(await run()).toMatchObject({ ok: false, provider: 'salutespeech', usedFallback: false });
    expect(http).not.toHaveBeenCalled();
  });
  it('pins recognition to the documented PCM wire', () => {
    const plan = prepareProviderWire({
      requestId: 'offline-attempt', sessionId: 'offline-session', rateId: 'offline-rate',
      provider: 'sber', model: 'salutespeech-rest-v1', operation: 'stt', purpose: 'public_onboarding',
      inputUnits: 3000, outputUnits: 0, payload: JSON.stringify({ audio_base64: Buffer.alloc(96000).toString('base64') }),
    });
    expect(plan.endpoint).toBe('https://smartspeech.sber.ru/rest/v1/speech:recognize');
    expect(plan.contentType).toBe('audio/x-pcm;bit=16;rate=16000');
    expect((plan.body as Blob).size).toBe(96000);
  });
  it('rejects overlong audio before provider admission', async () => {
    await expect(normalizeProductSttPcm(wav(61))).rejects.toThrow('PRODUCT_STT_AUDIO_INVALID');
    expect(http).not.toHaveBeenCalled();
  });
});
