import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ sockets: [] as any[] }));
vi.mock('ws', () => ({ default: class extends EventEmitter {
  constructor(public url: string, public options: any) { super(); mock.sockets.push(this); }
  send = vi.fn((_text: string, cb: (error?: Error) => void) => cb());
  close = vi.fn();
  terminate = vi.fn();
} }));
import { generateSpeech, isTtsConfigured } from '../../voice-tts';
const text = 'Здравствуйте, ASI.';
function emit(s: any, event: object) { s.emit('message', Buffer.from(JSON.stringify(event)), false); }
beforeEach(() => {
  mock.sockets.length = 0;vi.stubEnv('ASI_SYNTHETIC_NO_SEND','');
  vi.stubEnv('COMM_SALUTESPEECH_TTS_ENABLED', '1');
  vi.stubEnv('COMM_SALUTESPEECH_API_KEY', 'fixture-secret');
  vi.stubEnv('COMM_SALUTESPEECH_VOICE', 'Elena');
  vi.stubEnv('OPENAI_API_KEY', 'unused-legacy-secret');
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('unexpected network'); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('product SaluteSpeech transport, no Engine dependency', () => {
  it('synthetic interlock denies WebSocket and stops text at open after revocation', async () => {
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND','YES');vi.stubEnv('CI','false');expect(await generateSpeech(text)).toMatchObject({audio:null});expect(mock.sockets).toHaveLength(0);
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND','');const pending=generateSpeech(text);const socket=mock.sockets[0];vi.stubEnv('ASI_SYNTHETIC_NO_SEND','YES');socket.emit('open');expect(await pending).toMatchObject({audio:null});expect(socket.send).not.toHaveBeenCalled();
  });
  it('uses the pinned TLS endpoint, approved voice and one request, returns valid WAV', async () => {
    expect(isTtsConfigured()).toBe(true);
    const pending = generateSpeech(text); const s = mock.sockets[0];
    expect(s.url).toBe('wss://foundation-models.api.cloud.ru/v1/realtime');
    expect(s.options).toMatchObject({ headers: { Authorization:'Bearer fixture-secret' }, followRedirects:false, rejectUnauthorized:true });
    s.emit('open');
    expect(JSON.parse(s.send.mock.calls[0][0])).toMatchObject({model:'GigaChat/SaluteSpeech',response:{audio:{output:{voice:'Bab-Debate'}},input:[{content:[{text:'Здравствуйте, эй эс ай.'}]}]}});
    emit(s,{type:'response.output_audio.delta',delta:Buffer.from([1,2,3,4]).toString('base64')});
    emit(s,{type:'response.done',response:{status:'completed'}});
    const r=await pending; expect(r).toMatchObject({provider:'salutespeech',format:'wav',fallbackUsed:false});
    const wav=Buffer.from(r.audio!); expect(wav.toString('ascii',0,4)).toBe('RIFF'); expect(wav.readUInt32LE(24)).toBe(24000); expect(wav.subarray(44)).toEqual(Buffer.from([1,2,3,4]));
    expect(s.send).toHaveBeenCalledTimes(1); expect(s.close).toHaveBeenCalledTimes(1); expect(fetch).not.toHaveBeenCalled();
  });
  it('fails closed with missing key or unknown voice even if legacy credentials exist', async () => {
    vi.stubEnv('COMM_SALUTESPEECH_API_KEY',''); expect(isTtsConfigured()).toBe(false);
    expect(await generateSpeech(text)).toMatchObject({audio:null,provider:'salutespeech',fallbackUsed:false});
    vi.stubEnv('COMM_SALUTESPEECH_API_KEY','fixture-secret'); vi.stubEnv('COMM_SALUTESPEECH_VOICE','unapproved');
    expect(await generateSpeech(text)).toMatchObject({audio:null}); expect(mock.sockets).toHaveLength(0); expect(fetch).not.toHaveBeenCalled();
  });
  it('never retries or leaks credentials after a provider error', async () => {
    const pending=generateSpeech(text); const s=mock.sockets[0]; s.emit('open');
    emit(s,{type:'error',message:'fixture-secret'}); const r=await pending;
    expect(r).toMatchObject({audio:null,errorType:'salutespeech_unavailable',fallbackUsed:false});
    expect(JSON.stringify(r)).not.toContain('fixture-secret'); expect(s.terminate).toHaveBeenCalledTimes(1); expect(mock.sockets).toHaveLength(1); expect(fetch).not.toHaveBeenCalled();
  });
  it('returns text-only readiness with Whisper selected and TTS disabled, even with legacy keys', async () => {
    vi.stubEnv('COMM_CLOUD_WHISPER_STT_ENABLED','1');vi.stubEnv('COMM_SALUTESPEECH_TTS_ENABLED','0');
    expect(isTtsConfigured()).toBe(false);expect(await generateSpeech(text)).toMatchObject({audio:null,errorType:'salutespeech_not_configured'});expect(mock.sockets).toHaveLength(0);expect(fetch).not.toHaveBeenCalled();
  });
  it('handles WebSocket HTTP 403 immediately with no alternative provider', async () => {
    const pending=generateSpeech(text); const socket=mock.sockets[0]; const resume=vi.fn();
    socket.emit('unexpected-response',{}, {statusCode:403,resume});
    expect(await pending).toMatchObject({audio:null,errorType:'salutespeech_unavailable',fallbackUsed:false});expect(resume).toHaveBeenCalledOnce();expect(socket.terminate).toHaveBeenCalledOnce();expect(fetch).not.toHaveBeenCalled();
  });
  it('does not deliver incomplete audio on disconnect', async () => {
    const pending=generateSpeech(text); const s=mock.sockets[0]; s.emit('open'); emit(s,{type:'response.output_audio.delta',delta:'AQI='}); s.emit('close');
    expect(await pending).toMatchObject({audio:null}); expect(mock.sockets).toHaveLength(1);
  });
  it('bounds time to one absolute deadline', async () => {
    vi.useFakeTimers(); const pending=generateSpeech(text); const s=mock.sockets[0]; s.emit('open');
    await vi.advanceTimersByTimeAsync(30000); expect(await pending).toMatchObject({audio:null}); expect(s.terminate).toHaveBeenCalledTimes(1);
  });
});
