import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
function oauth(){return new Response(JSON.stringify({access_token:'test-only',expires_at:Date.now()+1800000}));}
function reply(){return new Response(JSON.stringify({status:200,result:[{normalized_text:'Здравствуйте'}]}));}
describe('product SaluteSpeech STT offline',()=>{
 it('synthetic interlock denies OAuth and STT',async()=>{vi.stubEnv('ASI_SYNTHETIC_NO_SEND','YES');vi.stubEnv('CI','false');expect((await run()).ok).toBe(false);expect(http).not.toHaveBeenCalled();});
 it('uses the documented endpoints and 3 seconds of PCM',async()=>{
  http.mockResolvedValueOnce(oauth()).mockResolvedValueOnce(reply());expect(await run()).toMatchObject({ok:true,provider:'salutespeech',text:'Здравствуйте',usedFallback:false});
  expect(http.mock.calls[0][0]).toBe('https://ngw.devices.sberbank.ru:9443/api/v2/oauth');expect(String(http.mock.calls[0][1].body)).toBe('scope=SALUTE_SPEECH_CORP');
  expect(http.mock.calls[1][0]).toBe('https://smartspeech.sber.ru/rest/v1/speech:recognize');expect(http.mock.calls[1][1].body.byteLength).toBe(96000);expect(http.mock.calls[1][1].headers['Content-Type']).toBe('audio/x-pcm;bit=16;rate=16000');
 });
 it('reuses an unexpired OAuth token',async()=>{http.mockResolvedValueOnce(oauth()).mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());expect((await run()).ok).toBe(true);expect((await run()).ok).toBe(true);expect(http).toHaveBeenCalledTimes(3);});
 it('rejects shared credentials',async()=>{vi.stubEnv('COMM_SALUTESPEECH_API_KEY',fixture);expect((await run()).ok).toBe(false);expect(http).not.toHaveBeenCalled();});
 it('rejects audio longer than one minute before network',async()=>{expect((await run(61)).ok).toBe(false);expect(http).not.toHaveBeenCalled();});
 it('fails without retry on HTTP rejection',async()=>{http.mockResolvedValueOnce(new Response('',{status:401}));expect(await run()).toMatchObject({ok:false,usedFallback:false});expect(http).toHaveBeenCalledTimes(1);});
});
