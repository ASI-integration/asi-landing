import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync,chmodSync,symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeProductSttPcm, productSttPcmToWav } from '../product-stt-audio';
import { transcribeWithConfiguredStt } from '../stt';
import { decodeProviderWire, prepareProviderWire } from '../provider-wire-contract';
import { detectProductTranscriptLanguage } from '../product-language';
import { productCloudWhisperConfig, productSaluteConfig } from '../product-salute-config';
const http=vi.fn();
const wav=(seconds=3)=>new Uint8Array(productSttPcmToWav(Buffer.alloc(seconds*32000))).buffer;
const run=(audio=wav())=>transcribeWithConfiguredStt({audioBuffer:audio,filename:'test.audio'});
beforeEach(()=>{http.mockReset();vi.stubEnv('ASI_SYNTHETIC_NO_SEND','');vi.stubGlobal('fetch',http);vi.stubEnv('COMM_CLOUD_WHISPER_STT_ENABLED','1');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY','offline-fixture');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY_FILE','');vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED','0');vi.stubEnv('COMM_SALUTESPEECH_API_KEY','tts-fixture');vi.stubEnv('VOICE_TRANSCRIPTION_DISABLED','0');});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
const attempt = {
  requestId: 'offline-attempt', sessionId: 'offline-session', rateId: 'offline-rate',
  provider: 'cloudru', model: 'openai/whisper-large-v3', operation: 'stt', purpose: 'public_onboarding',
  inputUnits: 3000, outputUnits: 0, payload: JSON.stringify({ audio_base64: Buffer.alloc(96000).toString('base64') }),
} as const;
describe('Cloud.ru Whisper product wire', () => {
  it('denies configured Whisper without trusted admission and never falls back', async () => {
    expect(await run()).toMatchObject({ ok: false, provider: 'cloud_whisper', usedFallback: false });
    expect(http).not.toHaveBeenCalled();
  });
  it('prepares exact multipart audio without a forced language', () => {
    const plan = prepareProviderWire(attempt);
    expect(plan.endpoint).toBe('https://foundation-models.api.cloud.ru/v1/audio/transcriptions');
    const body = plan.body as FormData;
    expect(body.get('model')).toBe(attempt.model);
    expect((body.get('file') as File).size).toBe(96044);
    expect(body.has('language')).toBe(false);
  });
  it('keeps bounded provider text and explicit language evidence', () => {
    const body = new TextEncoder().encode(JSON.stringify({ text: 'What time is checkout?', language: 'english' }));
    expect(decodeProviderWire(attempt, 200, 'application/json', body).value).toEqual({ text: 'What time is checkout?', language: 'english' });
    expect(detectProductTranscriptLanguage('Bonjour', 'fr')).toBeUndefined();
    expect(detectProductTranscriptLanguage('До скольки выезд?')).toBe('ru');
  });
  it('rejects shared configuration for TTS and conflicting selections', () => {
    vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED', '1');
    expect(productCloudWhisperConfig()).toBeNull();
    vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED', '0');
    vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY', 'tts-fixture');
    vi.stubEnv('COMM_SALUTESPEECH_TTS_ENABLED', '1');
    expect(productSaluteConfig()).toBeNull();
  });
 it('reads only a private owner-only key file, not a symlink',()=>{const dir=mkdtempSync(join(tmpdir(),'asi-whisper-test-'));try{const file=join(dir,'key');const link=join(dir,'link');writeFileSync(file,'offline-file-fixture',{mode:0o600});vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY','');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY_FILE',file);expect(productCloudWhisperConfig()).toEqual({key:'offline-file-fixture'});chmodSync(file,0o644);expect(productCloudWhisperConfig()).toBeNull();chmodSync(file,0o600);symlinkSync(file,link);vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY_FILE',link);expect(productCloudWhisperConfig()).toBeNull();}finally{rmSync(dir,{recursive:true,force:true});}});
 it('normalizes an offline Telegram OGG fixture without a provider', async () => {
   const ogg = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
     '-i', 'sine=frequency=440:sample_rate=16000', '-t', '3', '-c:a', 'libopus', '-f', 'ogg', 'pipe:1']);
   expect(await normalizeProductSttPcm(new Uint8Array(ogg).buffer)).toHaveLength(96000);
   expect(http).not.toHaveBeenCalled();
 });
 it('honors global transcription stop',async()=>{vi.stubEnv('VOICE_TRANSCRIPTION_DISABLED','1');expect((await run()).ok).toBe(false);expect(http).not.toHaveBeenCalled();});
});
