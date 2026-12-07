import {describe,it,expect,vi} from 'vitest';
import {createPostgresClaimedExecutor} from '../comm-finance-dispatch-claim';
import {hashPaidAttempt,type PreparedPaidAttempt} from '../paid-provider-admission';
import {WIRE_CONTRACT_VERSION,type FencedDispatchRequest} from '../global-fenced-dispatch';
import type {FinanceSqlConnection} from '../comm-finance-postgres';
import {TURBO_MODEL,TURBO_VOICES} from '../admitted-voice-dialogue';

const a:PreparedPaidAttempt={requestId:'30000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000001',rateId:'fixture',provider:'elevenlabs',model:TURBO_MODEL,operation:'tts',purpose:'regular',inputUnits:5,outputUnits:0,payload:JSON.stringify({voice_id:TURBO_VOICES.Jade,output_format:'mp3_44100_128',body:{text:'Hello',model_id:TURBO_MODEL,language_code:'en'}})};
const g={requestId:a.requestId,requestHash:hashPaidAttempt(a),currency:'RUB' as const,maximumMicros:10001,provider:a.provider,model:a.model,operation:a.operation};
const req:FencedDispatchRequest={attempt:a,reservation:g,minimumGlobalKopecks:2,wireVersion:WIRE_CONTRACT_VERSION};
const reply={allowed:true,request_id:g.requestId,request_hash:g.requestHash,currency:g.currency,maximum_micros:g.maximumMicros,provider:g.provider,model:g.model,operation:g.operation};
function fixture(options:{role?:string;reply?:unknown;commit?:()=>Promise<{command:string;rows:unknown[]}>;releaseFail?:boolean;globalFail?:boolean}={}){
 const events:string[]=[];
 const query=vi.fn(async(sql:string,values?:unknown[])=>{
  if(sql.startsWith('BEGIN')){events.push('begin');return {command:'BEGIN',rows:[]};}
  if(sql.startsWith('SELECT current_user'))return {command:'SELECT',rows:[{role:options.role??'asi_comm_dispatch_executor'}]};
  if(sql.includes('claim_committed_dispatch')){events.push('claim');expect(values).toEqual([g.requestId,g.requestHash,g.provider,g.model,g.operation,g.maximumMicros]);return {command:'SELECT',rows:[{grant_json:JSON.stringify(options.reply??reply)}]};}
  if(sql==='COMMIT'){events.push('commit');return options.commit?await options.commit():{command:'COMMIT',rows:[]};}
  if(sql==='ROLLBACK'){events.push('rollback');return {command:'ROLLBACK',rows:[]};}
  throw new Error('unexpected SQL');
 });
 const release=vi.fn((destroy?:boolean)=>{events.push('release:'+destroy);if(options.releaseFail)throw new Error('release');});
 const c:FinanceSqlConnection={query,release};
 const acquire=vi.fn(async()=>c);
 const execute=vi.fn(async(r:FencedDispatchRequest)=>{events.push('global');expect(r).toEqual(req);if(options.globalFail)throw new Error('lost');return 'fixture receipt';});
 return {events,query,release,acquire,execute,claim:createPostgresClaimedExecutor(acquire,execute)};
}
describe('executor-side committed finance claim (connection fixtures)',()=>{
 it('passes exact independently bound request after confirmed commit and release',async()=>{
  const f=fixture();expect(await f.claim(req)).toBe('fixture receipt');expect(f.events).toEqual(['begin','claim','commit','release:false','global']);
 });
 it('does not execute during pending commit',async()=>{
  let finish!:(r:{command:string;rows:unknown[]})=>void;
  const f=fixture({commit:()=>new Promise(r=>{finish=r;})});const pending=f.claim(req);
  await vi.waitFor(()=>expect(f.events).toContain('commit'));expect(f.execute).not.toHaveBeenCalled();finish({command:'COMMIT',rows:[]});await expect(pending).resolves.toBe('fixture receipt');
 });
 it('rejects tampered payload or global cost before any SQL',async()=>{
  const f=fixture();
  await expect(f.claim({...req,attempt:{...a,payload:'{}'}})).rejects.toThrow();
  await expect(f.claim({...req,minimumGlobalKopecks:1})).rejects.toThrow();expect(f.acquire).not.toHaveBeenCalled();
 });
 it('requires separate executor role',async()=>{
  const f=fixture({role:'service_role'});await expect(f.claim(req)).rejects.toThrow();expect(f.events).toEqual(['begin','rollback','release:true']);expect(f.execute).not.toHaveBeenCalled();
 });
 it('rejects mismatched claim response before commit',async()=>{
  const f=fixture({reply:{...reply,request_hash:'bad'}});await expect(f.claim(req)).rejects.toThrow();expect(f.events).toEqual(['begin','claim','rollback','release:true']);expect(f.execute).not.toHaveBeenCalled();
 });
 it('commits explicit refusal without invoking global executor',async()=>{
  const f=fixture({reply:{allowed:false}});await expect(f.claim(req)).rejects.toThrow();expect(f.events).toEqual(['begin','claim','commit','release:false']);expect(f.execute).not.toHaveBeenCalled();
 });
 it('does not retry or rollback ambiguous commit',async()=>{
  const f=fixture({commit:async()=>{throw new Error('lost commit');}});await expect(f.claim(req)).rejects.toThrow();expect(f.events).toEqual(['begin','claim','commit','release:true']);expect(f.execute).not.toHaveBeenCalled();
 });
 it('rejects rollback command instead of commit',async()=>{
  const f=fixture({commit:async()=>({command:'ROLLBACK',rows:[]})});await expect(f.claim(req)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
 });
 it('does not execute if releasing committed connection fails',async()=>{
  const f=fixture({releaseFail:true});await expect(f.claim(req)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
 });
 it('does not retry or refund a lost global response',async()=>{
  const f=fixture({globalFail:true});await expect(f.claim(req)).rejects.toThrow();expect(f.execute).toHaveBeenCalledTimes(1);expect(f.events).toEqual(['begin','claim','commit','release:false','global']);
 });
});
