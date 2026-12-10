import {describe,it,expect,vi,beforeEach} from 'vitest';
import {ProcessOutcome,type IdentityResolution} from '../../types';
import type {FinanceSqlConnection} from '../comm-finance-postgres';
import type {FencedDispatchRequest} from '../global-fenced-dispatch';
import type {ProtectedGuestTurn} from '../../orchestrator';
const {bind,process}=vi.hoisted(()=>({bind:vi.fn(),process:vi.fn()}));
vi.mock('../../identity-binding',()=>({bindIdentity:bind}));
vi.mock('../../orchestrator',()=>({processMessage:process}));
import {handleProtectedTelegramAudio} from '../orchestrator';
const scope={sessionId:'10000000-0000-4000-8000-000000000001',verifiedReservation:true,audioConsent:true,
 purpose:'regular' as const,llm:{provider:'deepseek' as const,model:'deepseek-flash',rateId:'llm'},
 stt:{provider:'yandex',model:'speechkit-v1-general-ru',rateId:'stt'},saluteRateId:'tts'};
const accountId='20000000-0000-4000-8000-000000000001';
const identity:IdentityResolution={role:'guest',entityType:'reservation',status:'resolved',reason:'verified_account_channel_binding',
 confidence:1,accountId,guestId:'guest-1',propertyId:'property-1',reservationId:'booking-1'};
const input={account:{accountId,authenticatedExternalRef:'42'},actor:'42',updateId:7,receivedAt:new Date(),pcm:new Uint8Array(96000),
 scope,responseMode:'voice' as const};
function fixture(){
 const trace:string[]=[],grants=new Map<string,Record<string,unknown>>(),claims=new Set<string>();
 let verified=true;
 function acquire(role:string){return async():Promise<FinanceSqlConnection>=>{
   let committed=false;
   return {async query(sql,v=[]){
     if(sql.startsWith('BEGIN'))return {command:'BEGIN',rows:[]};
     if(sql.startsWith('SELECT current_user'))return {command:'SELECT',rows:[{role}]};
     if(sql.includes('verify_guest_binding'))return {command:'SELECT',rows:[{verified}]};
     if(sql.includes('authorize_once')){
       const [id,,rate,hash]=v;
       const op=String(rate),mapping:Record<string,[string,string]>={stt:['yandex','speechkit-v1-general-ru'],llm:['deepseek','deepseek-flash'],tts:['cloudru','GigaChat/SaluteSpeech']};
       const [provider,model]=mapping[op];
       const grant={allowed:true,request_id:id,request_hash:hash,provider,model,operation:op,currency:'RUB',maximum_micros:20000};
       if(grants.has(String(id))||!verified)return {command:'SELECT',rows:[{grant_json:'{"allowed":false}'}]};
       grants.set(String(id),grant);trace.push('reserve:'+op);
       return {command:'SELECT',rows:[{grant_json:JSON.stringify(grant)}]};
     }
     if(sql.includes('claim_committed_dispatch')){
       const id=String(v[0]),g=grants.get(id);
       if(!g||claims.has(id)||!verified)return {command:'SELECT',rows:[{grant_json:'{"allowed":false}'}]};
       claims.add(id);trace.push('claim:'+g.operation);
       return {command:'SELECT',rows:[{grant_json:JSON.stringify(g)}]};
     }
     if(sql==='COMMIT'){committed=true;return {command:'COMMIT',rows:[]};}
     return {command:'ROLLBACK',rows:[]};
   },release(destroy){if(!destroy)expect(committed).toBe(true);}};
 };}
 const executeGlobal=vi.fn(async(req:FencedDispatchRequest)=>{
   const a=req.attempt;expect(claims.has(a.requestId)).toBe(true);trace.push('execute:'+a.operation);
   const base={status:'completed',requestId:a.requestId,requestHash:req.reservation.requestHash,globalReservationId:'fixture-'+a.requestId,reservedKopecks:2,wireVersion:req.wireVersion};
   return a.operation==='stt'?{...base,httpStatus:200,contentType:'application/json',bytes:Buffer.from(JSON.stringify({result:'Здравствуйте, я приехал'}))}:
     {...base,websocketStatus:'completed',contentType:'audio/pcm',bytes:new Uint8Array([0,1,2,3])};
 });
 const runtime={acquireAuthorizer:acquire('service_role'),acquireExecutor:acquire('asi_comm_dispatch_executor'),executeGlobal,
 readEngineHold:vi.fn(async()=>false),permitStage:vi.fn(async()=>true),verifyOwnedReceipt:vi.fn(async()=>true)};
 return {runtime,trace,grants,claims,revoke:()=>{verified=false;}};
}
beforeEach(()=>{bind.mockReset().mockResolvedValue(identity);process.mockReset().mockResolvedValue({outcome:ProcessOutcome.Replied,reply:'Добро пожаловать в ASI.'});});
describe('protected Telegram PCM integration (synthetic database and executor receipts)',()=>{
 it('passes STT to the actual processMessage contract, then speaks its existing answer without a second LLM',async()=>{
   const f=fixture(),r=await handleProtectedTelegramAudio(input,f.runtime);
   expect(r.status).toBe('processed');
   if(r.status!=='processed')throw Error('fixture');
   expect(Buffer.from(r.audio??[]).subarray(44)).toEqual(Buffer.from([0,1,2,3]));
   expect(process).toHaveBeenCalledTimes(1);
   const [e,a,t]=process.mock.calls[0];
   expect(e).toMatchObject({channel:'telegram',chatId:'42',externalUserId:'42',update_id:7,messageText:'Здравствуйте, я приехал'});
   expect(a).toEqual(input.account);expect((t as ProtectedGuestTurn).scope.sessionId).toBe(scope.sessionId);
   expect(f.trace).toEqual(['reserve:stt','claim:stt','execute:stt','reserve:tts','claim:tts','execute:tts']);
   expect(JSON.stringify(f.runtime.executeGlobal.mock.calls[1][0].attempt.payload)).toContain('эй эс ай');
   expect(f.runtime.permitStage.mock.calls).toHaveLength(2);
   expect(f.runtime.executeGlobal.mock.calls[0][0].attempt.inputUnits).toBe(1);
 });
 it('does not send audio or invoke the legacy route on denied scope or unowned receipt',async()=>{
   const f=fixture();f.runtime.verifyOwnedReceipt.mockResolvedValue(false);
   expect(await handleProtectedTelegramAudio(input,f.runtime)).toEqual({status:'denied',reason:'binding_unavailable'});
   expect(f.runtime.executeGlobal).not.toHaveBeenCalled();expect(process).not.toHaveBeenCalled();
 });
 it('does not invoke providers or business logic when no audio consent or unselected STT',async()=>{
   const f=fixture();
   for(const s of [{...scope,audioConsent:false},{...scope,stt:{...scope.stt,provider:'cloudru'}}])
     expect((await handleProtectedTelegramAudio({...input,scope:s},f.runtime)).status).toBe('denied');
   expect(bind).not.toHaveBeenCalled();expect(f.runtime.executeGlobal).not.toHaveBeenCalled();expect(process).not.toHaveBeenCalled();
 });
 it('never synthesizes text-only mode, escalations or private copyable data',async()=>{
   for(const [mode,reply,escalation] of [['text','Добро пожаловать.',false],['voice','Добро пожаловать.',true],['voice','Пароль: secret123',false]] as const){
     const f=fixture();process.mockResolvedValue({outcome:ProcessOutcome.Replied,reply,escalation});
     const r=await handleProtectedTelegramAudio({...input,responseMode:mode},f.runtime);
     expect(r.status).toBe('processed');expect(r).not.toHaveProperty('audio');expect(f.runtime.executeGlobal).toHaveBeenCalledTimes(1);
   }
 });
 it('preserves delivered text on revoked binding after processMessage',async()=>{
   const f=fixture();process.mockImplementation(async()=>{f.revoke();return {outcome:ProcessOutcome.Replied,reply:'Добро пожаловать.'};});
   const r=await handleProtectedTelegramAudio(input,f.runtime);
   expect(r).toMatchObject({status:'processed',brain:{reply:'Добро пожаловать.'}});expect(r).not.toHaveProperty('audio');
   expect(f.runtime.executeGlobal).toHaveBeenCalledTimes(1);
 });
 it('rejects repeated durable STT request without replaying processMessage',async()=>{
   const f=fixture();await handleProtectedTelegramAudio(input,f.runtime);
   expect((await handleProtectedTelegramAudio(input,f.runtime)).status).toBe('denied');
   expect(process).toHaveBeenCalledTimes(1);expect(f.runtime.executeGlobal).toHaveBeenCalledTimes(2);
 });
});
