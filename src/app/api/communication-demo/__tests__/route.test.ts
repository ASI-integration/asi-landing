import { mkdtempSync,readdirSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let budgetDir:string;
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
let POST:typeof import('../route').POST;
const request=(text:unknown,cookie?:string)=>new Request('https://example.test/api/communication-demo',{method:'POST',headers:{'Content-Type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(text)});
beforeEach(async()=>{budgetDir=mkdtempSync(join(tmpdir(),'asi-demo-budget-'));vi.stubEnv('COMM_PUBLIC_STT_BUDGET_DIR',budgetDir);vi.resetModules();vi.stubGlobal('fetch',vi.fn(()=>{throw Error('external network forbidden');}));POST=(await import('../route')).POST;});
afterEach(()=>{rmSync(budgetDir,{recursive:true,force:true});vi.unstubAllGlobals();vi.unstubAllEnvs();vi.useRealTimers();});
describe('public communication demo — real rules, no tenant data or provider calls',()=>{
 it('answers actual checkout question from fixture, not preset',async()=>{const r=await POST(request({text:'До скольки выезд?',lang:'ru'}));expect(r.status).toBe(200);expect(await r.json()).toMatchObject({ok:true,reply:expect.stringContaining('12:00'),remaining:7});expect(r.headers.get('set-cookie')).toContain('HttpOnly');expect(fetch).not.toHaveBeenCalled();});
 it('answers an English checkout question with a grounded English reply',async()=>{const r=await POST(request({text:'What time is checkout?',lang:'en'}));expect(r.status).toBe(200);expect(await r.json()).toMatchObject({ok:true,reply:expect.stringContaining('Checkout is by 12:00')});expect(fetch).not.toHaveBeenCalled();});
 it.each(['Bonjour, quelle heure est le checkout?', '¿Dónde está el aparcamiento?', '你好，请问什么时候退房？', 'أين موقف السيارات؟'])('politely clarifies unsupported text even when the UI is RU: %s',async(text)=>{const r=await POST(request({text,lang:'ru'}));expect(r.status).toBe(200);const d=await r.json();expect(d.action).toBe('needs_context');expect(d.reply).toContain('available in Russian and English');expect(d.reply).not.toMatch(/[А-Яа-яЁё]/);expect(d.remaining).toBe(7);expect(fetch).not.toHaveBeenCalled();});
 it('does not send an actual escalation',async()=>{const r=await POST(request({text:'Срочно, код не работает, я на улице и не могу попасть',lang:'ru'}));expect(await r.json()).toMatchObject({action:'escalate',reply:expect.stringContaining('никому не отправляются')});expect(fetch).not.toHaveBeenCalled();});
 it('rejects tenant and guest identity fields',async()=>{expect((await POST(request({text:'пароль',lang:'ru',accountId:'other'}))).status).toBe(400);expect(fetch).not.toHaveBeenCalled();});
 it('caps an opaque server session at eight messages',async()=>{let r=await POST(request({text:'hello',lang:'en'}));const cookie=r.headers.get('set-cookie')!.split(';')[0];for(let i=0;i<7;i++){r=await POST(request({text:'hello',lang:'en'},cookie));expect(r.status).toBe(200);}expect((await POST(request({text:'hello',lang:'en'},cookie))).status).toBe(429);});
 it('expires the session after eight minutes, clears the expired cookie, and permits a fresh window only on a new request',async()=>{
   vi.useFakeTimers();
   const r=await POST(request({text:'hello',lang:'en'}));
   expect(r.headers.get('set-cookie')).toContain('Max-Age=480');
   expect(await r.json()).toMatchObject({remaining:7,retryAfterMs:480000});
   const cookie=r.headers.get('set-cookie')!.split(';')[0];
   vi.setSystemTime(Date.now()+480001);
   const expired=await POST(request({text:'hello',lang:'en'},cookie));
   expect(expired.status).toBe(429);
   expect(await expired.json()).toMatchObject({error:'demo_session_expired',retryAfterMs:0});
   expect(expired.headers.get('set-cookie')).toContain('Max-Age=0');
   const fresh=await POST(request({text:'hello',lang:'en'}));
   expect(fresh.status).toBe(200);
   expect(await fresh.json()).toMatchObject({remaining:7,retryAfterMs:480000});
   expect(fetch).not.toHaveBeenCalled();
 });
 it('returns the original window reset duration without extending the exhausted quota',async()=>{
   vi.useFakeTimers();
   let r=await POST(request({text:'hello',lang:'en'}));
   const cookie=r.headers.get('set-cookie')!.split(';')[0];
   vi.setSystemTime(Date.now()+60000);
   for(let i=0;i<7;i++)r=await POST(request({text:'hello',lang:'en'},cookie));
   expect(await r.json()).toMatchObject({remaining:0,retryAfterMs:420000});
   const blocked=await POST(request({text:'hello',lang:'en'},cookie));
   expect(blocked.status).toBe(429);
   expect(await blocked.json()).toMatchObject({error:'demo_limit',retryAfterMs:420000});
   expect(fetch).not.toHaveBeenCalled();
 });
});

describe('public voice demo opt-in',()=>{
 const voiceRequest=(origin='https://example.test')=>new Request('https://example.test/api/communication-demo',{method:'POST',headers:{origin,'Content-Type':'application/octet-stream'},body:new Uint8Array([1,2,3])});
 it('does not open public STT by default',async()=>{vi.stubEnv('COMM_PUBLIC_VOICE_DEMO_ENABLED','0');expect((await POST(voiceRequest())).status).toBe(503);expect(fetch).not.toHaveBeenCalled();});
 it('rejects cross-origin voice and invalid audio without network',async()=>{vi.stubEnv('COMM_PUBLIC_VOICE_DEMO_ENABLED','1');vi.stubEnv('COMM_CLOUD_WHISPER_STT_ENABLED','1');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY','offline-fixture');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY_FILE','');vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED','0');expect((await POST(voiceRequest('https://other.test'))).status).toBe(403);expect((await POST(voiceRequest())).status).toBe(503);expect(fetch).not.toHaveBeenCalled();});
 it('fails closed with product flags and no trusted finance runtime', async () => {
   vi.stubEnv('COMM_PUBLIC_VOICE_DEMO_ENABLED', '1');
   vi.stubEnv('COMM_CLOUD_WHISPER_STT_ENABLED', '1');
   vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY', 'offline-fixture');
   vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY_FILE', '');
   vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED', '0');
   vi.stubEnv('VOICE_TRANSCRIPTION_DISABLED', '0');
   const text = await POST(request({ text: 'checkout', lang: 'en' }));
   const cookie = text.headers.get('set-cookie')!.split(';')[0];
   const { productSttPcmToWav } = await import('@/lib/communication/voice/product-stt-audio');
   const response = await POST(new Request('https://example.test/api/communication-demo', {
     method: 'POST',
     headers: {
       origin: 'https://example.test', cookie, 'Content-Type': 'application/octet-stream',
       'X-Voice-Session-Id': '00000000-0000-4000-8000-000000000001',
       'X-Voice-Attempt-Id': '00000000-0000-4000-8000-000000000002',
     },
     body: new Uint8Array(productSttPcmToWav(Buffer.alloc(3200))),
   }));
   expect(response.status).toBe(503);
   expect(await response.json()).toMatchObject({ ok: false, error: 'stt_unavailable' });
   expect(readdirSync(budgetDir)).toEqual([]);
   expect(fetch).not.toHaveBeenCalled();
 });
});
