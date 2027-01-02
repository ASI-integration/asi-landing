import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({auth:vi.fn(),owner:vi.fn(),review:vi.fn(),identity:vi.fn(),memory:vi.fn(),booking:vi.fn(),fields:vi.fn(),sttConfig:vi.fn(),ttsConfig:vi.fn(),stt:vi.fn(),tts:vi.fn(),finance:vi.fn(),productStt:vi.fn(),guestReply:vi.fn()}));
vi.mock('@/lib/cabinet/api-auth',()=>({requireCabinetSession:m.auth}));
vi.mock('@/lib/accounts',()=>({resolveOwnerAccountIdForUser:m.owner}));
vi.mock('@/lib/communication/operator-review',()=>({getEscalationReviewForAccount:m.review}));
vi.mock('@/lib/communication/identity-binding',()=>({bindIdentity:m.identity}));
vi.mock('@/lib/communication/guest-long-term-memory',async importOriginal=>({...await importOriginal<object>(),loadRelevantGuestMemory:m.memory}));
vi.mock('@/lib/communication/telegram-booking-object-memory',async importOriginal=>({...await importOriginal<object>(),resolveTelegramGuestBookingObjectContext:m.booking,bookingObjectContextToAutopilotFields:m.fields}));
vi.mock('@/lib/communication/voice/product-salute-config',async original=>({...await original<object>(),productSaluteConfig:m.ttsConfig,productSttConfigured:m.sttConfig}));
vi.mock('@/lib/communication/voice/stt',()=>({transcribeWithConfiguredStt:m.stt}));
vi.mock('@/lib/communication/voice/product-salute-tts',()=>({synthesizeProductSalute:m.tts,synthesizeProductGuestReplyOrText:m.guestReply}));
vi.mock('@/lib/communication/voice/cabinet-product-voice',()=>({resolveCabinetProductVoice:m.finance}));
vi.mock('@/lib/communication/voice/product-cloud-whisper-stt',()=>({transcribeProductCloudWhisper:m.productStt}));
let POST:typeof import('../route').POST;
const audioCall=(origin='https://example.test',body=new Uint8Array([1,2,3]))=>POST(new Request('https://example.test/api/preview',{method:'POST',headers:{origin,'Content-Type':'application/octet-stream'},body}),{params:Promise.resolve({reviewId:'r1'})});
const call=(text='До скольки выезд?',origin='https://example.test')=>POST(new Request('https://example.test/api/preview',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({text})}),{params:Promise.resolve({reviewId:'r1'})});
beforeEach(async()=>{
 vi.resetModules();vi.resetAllMocks();vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','0');vi.stubEnv('VOICE_REPLY_ENABLED','1');vi.stubGlobal('fetch',vi.fn(()=>{throw Error('no network');}));
 m.auth.mockResolvedValue({session:{userId:'owner'}});m.owner.mockResolvedValue('a1');m.review.mockReturnValue({reviewId:'r1',accountId:'a1',channel:'telegram',role:'guest',targetId:'42',actorId:'42',source:{guest_id:'g1'},propertyId:'p1',reservationId:'b1'});
 m.identity.mockResolvedValue({status:'resolved',role:'guest',reason:'verified_account_channel_binding',accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1'});
 m.memory.mockResolvedValue({preferredLanguage:'ru',preferredCommunicationMode:'voice',preferences:[],events:[]});m.booking.mockResolvedValue({booking_resolved:true,property_resolved:true,access_verified:true});m.fields.mockReturnValue({booking:{id:'b1',verified:true,checkoutTime:'12:00'},object:{id:'p1'},bookingVerified:true,propertyResolved:true});
 m.finance.mockResolvedValue(undefined);m.productStt.mockResolvedValue({text:'До скольки выезд?',language:'ru'});m.guestReply.mockImplementation(async(reply:string)=>({reply}));
 m.sttConfig.mockReturnValue({});m.ttsConfig.mockReturnValue({});m.stt.mockResolvedValue({ok:true,provider:'cloud_whisper',usedFallback:false,text:'До скольки выезд?'});m.tts.mockResolvedValue(new Uint8Array([1,2,3]).buffer);
 POST=(await import('../route')).POST;
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe('cabinet voice preview: authorized account, scoped guest, real decision core',()=>{
 it('blocks audio with explicit financial error even when speech keys and flags are configured',async()=>{
   const r=await audioCall();expect(r.status).toBe(503);
   expect(await r.json()).toMatchObject({ok:false,error:'voice_finance_unavailable',textPreviewAvailable:true});
   expect(m.stt).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();expect(m.memory).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
 });
 it('keeps verified text preview working without STT, TTS or outbound effects',async()=>{
   const r=await call();expect(r.status).toBe(200);
   expect(await r.json()).toMatchObject({ok:true,preview:true,transcript:'До скольки выезд?',reply:expect.stringContaining('12:00')});
   expect(m.memory).toHaveBeenCalledWith({accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1',reservationSource:'telegram',requestText:'До скольки выезд?'});
   expect(m.stt).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
 });
 it.each(['Bonjour','你好','12345'])('clarifies unsupported typed language: %s',async(text)=>{
   const r=await call(text);expect(r.status).toBe(200);const d=await r.json();expect(d.action).toBe('needs_context');expect(d.reply).toContain('available in Russian and English');expect(m.memory).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();
 });
 it('supports authorized typed preview and clarifies foreign text without STT, memory or TTS',async()=>{const r=await POST(new Request('https://example.test/api/preview',{method:'POST',headers:{origin:'https://example.test','Content-Type':'application/json'},body:JSON.stringify({text:'Bonjour, quelle heure est le checkout?'})}),{params:Promise.resolve({reviewId:'r1'})});expect(r.status).toBe(200);const d=await r.json();expect(d.action).toBe('needs_context');expect(d.reply).toContain('available in Russian and English');expect(m.stt).not.toHaveBeenCalled();expect(m.memory).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();});
 it('answers English checkout in English despite Russian memory',async()=>{const r=await call('Hello, what time is checkout?');expect(r.status).toBe(200);const d=await r.json();expect(d.reply).toContain('Checkout is by 12:00');expect(d.reply).not.toMatch(/[А-Яа-яЁё]/);expect(m.tts).not.toHaveBeenCalled();});
 it('localizes English escalation without sending anything',async()=>{const r=await call('I cannot open the door, please help urgently');expect(r.status).toBe(200);const d=await r.json();expect(d.reply).not.toMatch(/[А-Яа-яЁё]/);expect(d.action).toBe('escalate');expect(m.tts).not.toHaveBeenCalled();});
 it('rejects unauthenticated request before voice processing',async()=>{m.auth.mockResolvedValue({error:new Response(null,{status:401})});expect((await call()).status).toBe(401);expect(m.stt).not.toHaveBeenCalled();});
 it('rejects review outside owner account before loading guest memory',async()=>{m.review.mockReturnValue(null);expect((await call()).status).toBe(404);expect(m.review).toHaveBeenCalledWith('r1','a1');expect(m.memory).not.toHaveBeenCalled();expect(m.stt).not.toHaveBeenCalled();});
 it('rejects binding to another guest',async()=>{m.identity.mockResolvedValue({status:'resolved',role:'guest',reason:'verified_account_channel_binding',accountId:'a1',guestId:'g2',propertyId:'p1',reservationId:'b1'});expect((await call()).status).toBe(409);expect(m.stt).not.toHaveBeenCalled();});
 it('rejects missing STT configuration without provider call',async()=>{m.sttConfig.mockReturnValue(null);expect((await audioCall()).status).toBe(503);expect(m.stt).not.toHaveBeenCalled();});
 it('rejects cross-origin calls',async()=>{expect((await audioCall('https://other.test')).status).toBe(403);expect(m.stt).not.toHaveBeenCalled();});
 it('honors text-only guest preference',async()=>{m.memory.mockResolvedValue({preferredLanguage:'ru',preferredCommunicationMode:'text',preferences:[],events:[]});const r=await call();expect(r.status).toBe(200);expect(await r.json()).not.toHaveProperty('audioBase64');expect(m.tts).not.toHaveBeenCalled();});
 it('does not release response when identity is revoked after input',async()=>{m.identity.mockResolvedValueOnce({status:'resolved',role:'guest',reason:'verified_account_channel_binding',accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1'}).mockResolvedValue({status:'unresolved'});expect((await call()).status).toBe(409);expect(m.memory).not.toHaveBeenCalled();expect(m.tts).not.toHaveBeenCalled();});
});
// The former opt-in live test is retained in the acceptance evidence only.
// Reintroduce a live test with the real guest-specific finance grant and
// committed dispatch claim; never exercise a provider via mocked admission.

describe('cabinet composition and safe text fallback (no live provider)',()=>{
 it('passes exact owner/guest/booking scope to product admission and asks for text on denial',async()=>{
  vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');
  const r=await audioCall();
  expect(r.status).toBe(503);expect(await r.json()).toMatchObject({textPreviewAvailable:true,error:'voice_finance_unavailable'});
  expect(m.finance).toHaveBeenCalledWith(expect.objectContaining({guest:{accountId:'a1',guestId:'g1',propertyId:'p1',reservationId:'b1',channel:'telegram',authenticatedExternalRef:'42'},operation:'stt',reviewId:'r1'}));
  expect(m.productStt).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
 });
 it('uses the admitted product recognizer, keeps the reply when TTS is denied',async()=>{
  vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');
  m.finance.mockResolvedValueOnce({fixture:true}).mockResolvedValue(undefined);
  const r=await audioCall();
  expect(r.status).toBe(200);expect(await r.json()).toMatchObject({ok:true,reply:expect.stringContaining('12:00')});
  expect(m.productStt).toHaveBeenCalledTimes(1);expect(m.stt).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
 });
 it('preserves ordinary typed preview for legacy sessions with no financial binding',async()=>{
  vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');
  const r=await call();expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ok:true,reply:expect.stringContaining('12:00')});
  expect(m.finance).not.toHaveBeenCalled();expect(m.productStt).not.toHaveBeenCalled();
 });
});

it.each(['До скольки выезд?','Hello, what time is checkout?'])('legacy text without financial binding: %s',async text=>{
 vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');
 m.finance.mockResolvedValue(undefined);
 const r=await call(text);expect(r.status).toBe(200);
 expect(await r.json()).toMatchObject({ok:true,reply:expect.stringContaining('12:00')});
 expect(m.finance).not.toHaveBeenCalled();expect(m.productStt).not.toHaveBeenCalled();
});
it('propagates the HTTP signal to admitted voice composition',async()=>{
 vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');
 const c=new AbortController();
 const req=new Request('https://example.test/api/preview',{method:'POST',headers:{origin:'https://example.test','Content-Type':'application/octet-stream'},body:new Uint8Array([1,2,3]),signal:c.signal});
 await POST(req,{params:Promise.resolve({reviewId:'r1'})});
 expect(m.finance).toHaveBeenCalledWith(expect.objectContaining({signal:req.signal}));
});
it('cancels a stalled audio upload after its total read deadline without finance',async()=>{
 vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');vi.useFakeTimers();
 try{
  const req=new Request('https://example.test/api/preview',{method:'POST',headers:{origin:'https://example.test','Content-Type':'application/octet-stream'},body:new ReadableStream<Uint8Array>({start(){}}),duplex:'half'} as RequestInit);
  const pending=POST(req,{params:Promise.resolve({reviewId:'r1'})});
  await vi.advanceTimersByTimeAsync(11000);
  const r=await pending;expect(r.status).toBe(400);expect(m.finance).not.toHaveBeenCalled();
 }finally{vi.useRealTimers();}
});

it('does not disclose unsupported-language transcript after booking access revocation',async()=>{
 m.booking.mockResolvedValue({booking_resolved:true,property_resolved:true,access_verified:false});
 const r=await call('Bonjour');expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty('transcript');expect(m.memory).not.toHaveBeenCalled();
});
it('rechecks booking after STT even for an unsupported language',async()=>{
 vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');m.finance.mockResolvedValue({fixture:true});
 m.productStt.mockImplementation(async()=>{m.booking.mockResolvedValue({booking_resolved:true,property_resolved:true,access_verified:false});return {text:'Bonjour',unsupportedLanguage:true};});
 const r=await audioCall();expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty('transcript');
});
it('preserves verified text if optional TTS rejects and does not retry',async()=>{
 vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');m.finance.mockResolvedValue({fixture:true});m.guestReply.mockRejectedValue(new Error('TTS unavailable'));
 const r=await audioCall();expect(r.status).toBe(200);const body=await r.json();expect(body.reply).toContain('12:00');expect(body).not.toHaveProperty('audioBase64');expect(m.guestReply).toHaveBeenCalledTimes(1);
});
it('checks booking again before releasing text after optional audio',async()=>{
 vi.stubEnv('COMM_CABINET_PRODUCT_VOICE_ENABLED','1');m.finance.mockResolvedValue({fixture:true});m.guestReply.mockImplementation(async(reply:string)=>{m.booking.mockResolvedValue({booking_resolved:true,property_resolved:true,access_verified:false});return {reply};});
 const r=await audioCall();expect(r.status).toBe(409);expect(await r.json()).not.toHaveProperty('reply');
});
