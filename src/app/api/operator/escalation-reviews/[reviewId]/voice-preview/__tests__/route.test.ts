import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {execFileSync} from 'node:child_process';
const liveFetch=globalThis.fetch;
const liveKeyFile=process.env.ASI_LIVE_WHISPER_KEY_FILE;
const liveEnabled=process.env.ASI_RUN_LIVE_WHISPER_ONCE==='1'&&!!liveKeyFile;
const m=vi.hoisted(()=>({auth:vi.fn(),owner:vi.fn(),review:vi.fn(),identity:vi.fn(),memory:vi.fn(),booking:vi.fn(),fields:vi.fn(),sttConfig:vi.fn(),ttsConfig:vi.fn(),stt:vi.fn(),tts:vi.fn()}));
vi.mock('@/lib/cabinet/api-auth',()=>({requireCabinetSession:m.auth}));
vi.mock('@/lib/accounts',()=>({resolveOwnerAccountIdForUser:m.owner}));
vi.mock('@/lib/communication/operator-review',()=>({getEscalationReviewForAccount:m.review}));
vi.mock('@/lib/communication/identity-binding',()=>({bindIdentity:m.identity}));
vi.mock('@/lib/communication/guest-long-term-memory',async importOriginal=>({...await importOriginal<object>(),loadRelevantGuestMemory:m.memory}));
vi.mock('@/lib/communication/telegram-booking-object-memory',async importOriginal=>({...await importOriginal<object>(),resolveTelegramGuestBookingObjectContext:m.booking,bookingObjectContextToAutopilotFields:m.fields}));
vi.mock('@/lib/communication/voice/product-salute-config',async original=>({...await original<object>(),productSaluteConfig:m.ttsConfig,productSttConfigured:m.sttConfig}));
vi.mock('@/lib/communication/voice/stt',()=>({transcribeWithConfiguredStt:m.stt}));
vi.mock('@/lib/communication/voice/product-salute-tts',()=>({synthesizeProductSalute:m.tts}));
let POST:typeof import('../route').POST;
const call=(origin='https://example.test',body=new Uint8Array([1,2,3]))=>POST(new Request('https://example.test/api/preview',{method:'POST',headers:{origin,'Content-Type':'application/octet-stream'},body}),{params:{reviewId:'r1'}});
beforeEach(async()=>{
 vi.resetModules();vi.resetAllMocks();vi.stubEnv('VOICE_REPLY_ENABLED','1');vi.stubGlobal('fetch',vi.fn(()=>{throw Error('no network');}));
 m.auth.mockResolvedValue({session:{userId:'owner'}});m.owner.mockResolvedValue('a1');m.review.mockReturnValue({reviewId:'r1',accountId:'a1',channel:'telegram',role:'guest',targetId:'42',actorId:'42',source:{guest_id:'g1'},propertyId:'p1',reservationId:'b1'});
 m.identity.mockResolvedValue({status:'resolved',role:'guest',reason:'verified_account_channel_binding',accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1'});
 m.memory.mockResolvedValue({preferredLanguage:'ru',preferredCommunicationMode:'voice',preferences:[],events:[]});m.booking.mockResolvedValue({booking_resolved:true,property_resolved:true,access_verified:true});m.fields.mockReturnValue({booking:{id:'b1',verified:true,checkoutTime:'12:00'},object:{id:'p1'},bookingVerified:true,propertyResolved:true});
 m.sttConfig.mockReturnValue({});m.ttsConfig.mockReturnValue({});m.stt.mockResolvedValue({ok:true,provider:'cloud_whisper',usedFallback:false,text:'До скольки выезд?'});m.tts.mockResolvedValue(new Uint8Array([1,2,3]).buffer);
 POST=(await import('../route')).POST;
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe('cabinet voice preview: authorized account, scoped guest, real decision core',()=>{
 it('runs STT -> existing guest memory -> decision -> TTS without sending a guest message',async()=>{const r=await call();expect(r.status).toBe(200);expect(await r.json()).toMatchObject({ok:true,preview:true,transcript:'До скольки выезд?',reply:expect.stringContaining('12:00'),audioBase64:'AQID'});expect(m.memory).toHaveBeenCalledWith({accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1',reservationSource:'telegram',requestText:'До скольки выезд?'});expect(m.tts).toHaveBeenCalledTimes(1);expect(fetch).not.toHaveBeenCalled();});
 it('returns the normal text answer with no TTS key',async()=>{m.ttsConfig.mockReturnValue(null);const r=await call();expect(r.status).toBe(200);expect(await r.json()).toMatchObject({ok:true,reply:expect.stringContaining('12:00')});expect(m.tts).not.toHaveBeenCalled();});
 it('returns the normal text answer when TTS rejects',async()=>{m.tts.mockRejectedValue(new Error('403'));const r=await call();expect(r.status).toBe(200);const data=await r.json();expect(data).toMatchObject({ok:true,reply:expect.stringContaining('12:00')});expect(data).not.toHaveProperty('audioBase64');expect(m.tts).toHaveBeenCalledTimes(1);});
 it.each([{text:'Bonjour',unsupportedLanguage:true},{text:'你好',language:'zh'},{text:'What time is checkout?',unsupportedLanguage:true},{text:'12345'}])('returns English clarification without loading guest memory or TTS for unsupported speech: %j',async(recognized)=>{m.stt.mockResolvedValue({ok:true,...recognized});const r=await call();expect(r.status).toBe(200);const d=await r.json();expect(d.action).toBe('needs_context');expect(d.reply).toContain('available in Russian and English');expect(d.reply).not.toMatch(/[А-Яа-яЁё]/);expect(d).not.toHaveProperty('audioBase64');expect(m.memory).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();});
 it('supports authorized typed preview and clarifies foreign text without STT, memory or TTS',async()=>{const r=await POST(new Request('https://example.test/api/preview',{method:'POST',headers:{origin:'https://example.test','Content-Type':'application/json'},body:JSON.stringify({text:'Bonjour, quelle heure est le checkout?'})}),{params:{reviewId:'r1'}});expect(r.status).toBe(200);const d=await r.json();expect(d.action).toBe('needs_context');expect(d.reply).toContain('available in Russian and English');expect(m.stt).not.toHaveBeenCalled();expect(m.memory).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();});
 it('answers English checkout in English despite Russian memory',async()=>{m.stt.mockResolvedValue({ok:true,language:'en',text:'Hello, what time is checkout?'});const r=await call();expect(r.status).toBe(200);const d=await r.json();expect(d.reply).toContain('Checkout is by 12:00');expect(d.reply).not.toMatch(/[А-Яа-яЁё]/);expect(m.tts).not.toHaveBeenCalled();});
 it('localizes English escalation without sending anything',async()=>{m.stt.mockResolvedValue({ok:true,language:'en',text:'I cannot open the door, please help urgently'});const r=await call();expect(r.status).toBe(200);const d=await r.json();expect(d.reply).not.toMatch(/[А-Яа-яЁё]/);expect(d.action).toBe('escalate');expect(m.tts).not.toHaveBeenCalled();});
 it('rejects unauthenticated request before voice processing',async()=>{m.auth.mockResolvedValue({error:new Response(null,{status:401})});expect((await call()).status).toBe(401);expect(m.stt).not.toHaveBeenCalled();});
 it('rejects review outside owner account before loading guest memory',async()=>{m.review.mockReturnValue(null);expect((await call()).status).toBe(404);expect(m.review).toHaveBeenCalledWith('r1','a1');expect(m.memory).not.toHaveBeenCalled();expect(m.stt).not.toHaveBeenCalled();});
 it('rejects binding to another guest',async()=>{m.identity.mockResolvedValue({status:'resolved',role:'guest',reason:'verified_account_channel_binding',accountId:'a1',guestId:'g2',propertyId:'p1',reservationId:'b1'});expect((await call()).status).toBe(409);expect(m.stt).not.toHaveBeenCalled();});
 it('rejects missing STT configuration without provider call',async()=>{m.sttConfig.mockReturnValue(null);expect((await call()).status).toBe(503);expect(m.stt).not.toHaveBeenCalled();});
 it('rejects cross-origin calls',async()=>{expect((await call('https://other.test')).status).toBe(403);expect(m.stt).not.toHaveBeenCalled();});
 it('honors text-only guest preference',async()=>{m.memory.mockResolvedValue({preferredLanguage:'ru',preferredCommunicationMode:'text',preferences:[],events:[]});const r=await call();expect(r.status).toBe(200);expect(await r.json()).not.toHaveProperty('audioBase64');expect(m.tts).not.toHaveBeenCalled();});
 it('does not release response when identity is revoked after STT',async()=>{m.identity.mockResolvedValueOnce({status:'resolved',role:'guest',reason:'verified_account_channel_binding',accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1'}).mockResolvedValue({status:'unresolved'});expect((await call()).status).toBe(409);expect(m.memory).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();});
});

// Opt-in single live request; all identities, booking and DB rows are synthetic.
// This case never runs in ordinary CI. No Telegram sends, DB writes or TTS calls.
it.runIf(liveEnabled)('LIVE: real 3s OGG -> Whisper -> scoped 24-month memory -> cabinet text response',async()=>{
  vi.stubEnv('COMM_CLOUD_WHISPER_STT_ENABLED','1');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY','');vi.stubEnv('COMM_CLOUD_WHISPER_API_KEY_FILE',liveKeyFile!);vi.stubEnv('COMM_SALUTESPEECH_STT_ENABLED','0');vi.stubEnv('COMM_SALUTESPEECH_TTS_ENABLED','0');vi.stubEnv('COMM_SALUTESPEECH_API_KEY','');vi.stubEnv('VOICE_TRANSCRIPTION_DISABLED','0');
  m.ttsConfig.mockReturnValue(null);
  const actualStt=await vi.importActual<typeof import('@/lib/communication/voice/stt')>('@/lib/communication/voice/stt');
  m.stt.mockImplementation(actualStt.transcribeWithConfiguredStt);
  const actualMemory=await vi.importActual<typeof import('@/lib/communication/guest-long-term-memory')>('@/lib/communication/guest-long-term-memory');
  const now=new Date();const recent=new Date(now.getTime()-30*86400000).toISOString();const old=new Date(now.getTime()-900*86400000).toISOString();
  const scope={account_id:'a1',guest_id:'g1'};
  const rows:Record<string,Record<string,unknown>[]>= {
    properties:[{id:'p1',account_id:'a1'}],tg_guest_reservations:[{id:'b1',property_id:'p1',guest_id:'g1'}],booking_ops_records:[{id:'ops-generated-b1',booking_id:'b1',account_id:'a1',property_id:'p1'}],
    guest_memory_profiles:[{...scope,preferred_language:'en',preferred_communication_mode:'voice',stay_count:2,first_seen_at:recent,last_seen_at:recent,last_stay_at:recent}],
    guest_memory_preferences:[{...scope,id:'recent',preference_key:'late_checkout',preference_value:'Prefers late checkout',source_kind:'explicit_guest',status:'active',updated_at:recent},{...scope,id:'expired',preference_key:'late_checkout',preference_value:'Expired preference',source_kind:'explicit_guest',status:'active',updated_at:old},{...scope,account_id:'other',id:'foreign',preference_key:'late_checkout',preference_value:'Foreign guest',source_kind:'explicit_guest',status:'active',updated_at:recent}],guest_memory_events:[],
  };
  const db={from(table:string){let data=rows[table]??[];const query={select:()=>query,eq:(key:string,value:unknown)=>{data=data.filter(row=>row[key]===value);return query;},gte:(key:string,value:string)=>{data=data.filter(row=>Date.parse(String(row[key]))>=Date.parse(value));return query;},lte:(key:string,value:string)=>{data=data.filter(row=>Date.parse(String(row[key]))<=Date.parse(value));return query;},order:()=>query,limit:()=>query,maybeSingle:async()=>({data:data[0]??null,error:null}),then:(resolve:(value:unknown)=>unknown)=>Promise.resolve(resolve({data,error:null}))};return query;}};
  let memoryChecked=false;
  m.memory.mockImplementation(async(input:Parameters<typeof actualMemory.loadRelevantGuestMemory>[0])=>{
    const memory=await actualMemory.loadRelevantGuestMemory({...input,db});
    expect(memory?.preferredLanguage).toBe('en');expect(memory?.stayCount).toBe(2);expect(memory?.preferences.map(p=>p.id)).toEqual([]);const retained=await actualMemory.loadGuestLongTermMemory({accountId:'a1',guestId:'g1'},db);expect(retained.preferences.map(p=>p.id)).toEqual(['recent']);memoryChecked=true;return memory;
  });
  let requests=0,status=0;
  vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{if(url!=='https://foundation-models.api.cloud.ru/v1/audio/transcriptions'||init.method!=='POST'||requests!==0)throw Error('unexpected network or retry');requests++;const res=await liveFetch(url,init);status=res.status;return res;});
  const ogg=execFileSync('ffmpeg',['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','flite=text=Hello. What time is checkout?:voice=slt','-af','apad','-t','3','-ac','1','-ar','16000','-c:a','libopus','-f','ogg','pipe:1']);
  const response=await call('https://example.test',new Uint8Array(ogg));const data=await response.json();
  console.info('LIVE_WHISPER_HTTP='+status+'; REQUESTS='+requests+'; CABINET_HTTP='+response.status);
  expect(status).toBe(200);expect(requests).toBe(1);expect(response.status).toBe(200);expect(data.transcript).toMatch(/checkout/i);expect(data.reply).toContain('Checkout is by 12:00');expect(data).not.toHaveProperty('audioBase64');expect(memoryChecked).toBe(true);expect(m.tts).not.toHaveBeenCalled();
  console.info('LIVE_TRANSCRIPT='+data.transcript+'; TEXT_REPLY='+data.reply+'; MEMORY_SCOPE_AND_RETENTION=PASS; TTS_CALLS=0');
},45000);
