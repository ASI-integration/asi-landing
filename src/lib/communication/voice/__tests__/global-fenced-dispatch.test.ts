import {describe,it,expect,vi} from 'vitest';
import {createGlobalFencedDispatch,WIRE_CONTRACT_VERSION,type FencedDispatchRequest} from '../global-fenced-dispatch';
import {hashPaidAttempt,runAdmittedProviderAttempt,type AdmissionRequest,type CommittedFinanceGrant,type PreparedPaidAttempt} from '../paid-provider-admission';
import {createPostgresAuthorizeOnce,type FinanceSqlConnection} from '../comm-finance-postgres';
import {TURBO_MODEL,TURBO_VOICES} from '../admitted-voice-dialogue';

const a:PreparedPaidAttempt={requestId:'30000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000001',rateId:'fixture',provider:'elevenlabs',model:TURBO_MODEL,operation:'tts',purpose:'regular',inputUnits:5,outputUnits:0,payload:JSON.stringify({voice_id:TURBO_VOICES.Jade,output_format:'mp3_44100_128',body:{text:'Hello',model_id:TURBO_MODEL,language_code:'en'}})};
const hash=hashPaidAttempt(a);
const g:CommittedFinanceGrant={requestId:a.requestId,requestHash:hash,currency:'RUB',maximumMicros:10001,provider:a.provider,model:a.model,operation:a.operation};
const ok={status:'completed',requestId:a.requestId,requestHash:hash,globalReservationId:'fixture-global-id',reservedKopecks:2,wireVersion:WIRE_CONTRACT_VERSION,httpStatus:200,contentType:'audio/mpeg',bytes:new Uint8Array([0x49,0x44,0x33,4])};
function fixture(){
  const events:string[]=[];
  let hold=false,cap=2;
  const seen=new Set<string>();
  const authorizeOnce=vi.fn(async(r:AdmissionRequest)=>{events.push('comm_commit');return {allowed:true,request_id:r.requestId,request_hash:r.requestHash,currency:'RUB',maximum_micros:g.maximumMicros,provider:a.provider,model:a.model,operation:a.operation};});
  const effect=vi.fn(()=>{events.push('fixture_effect');return ok;});
  // Synchronous serialized fixture, NOT the production global gate.
  const execute=vi.fn(async(r:FencedDispatchRequest)=>{
    events.push('global_check');
    if(hold||cap<r.minimumGlobalKopecks||seen.has(r.attempt.requestId))return {status:'denied'};
    seen.add(r.attempt.requestId);cap-=r.minimumGlobalKopecks;events.push('global_reserve');
    return effect();
  });
  const deps={readEngineHold:vi.fn(async()=>false),authorizeOnce,dispatchOnce:createGlobalFencedDispatch(execute)};
  return {events,authorizeOnce,effect,execute,deps,setHold:()=>{hold=true;},setCap:(n:number)=>{cap=n;}};
}
describe('global fence handoff contract (simulated executor)',()=>{
  it('passes immutable exact committed reservation before effect',async()=>{
    const f=fixture();
    expect(await runAdmittedProviderAttempt(a,f.deps)).toMatchObject({status:'completed',value:ok.bytes});
    expect(f.events).toEqual(['comm_commit','global_check','global_reserve','fixture_effect']);
    const r=f.execute.mock.calls[0][0];
    expect(r.reservation).toEqual(g);expect(r.minimumGlobalKopecks).toBe(2);
    expect(Object.isFrozen(r)&&Object.isFrozen(r.attempt)&&Object.isFrozen(r.reservation)).toBe(true);
  });
  it('rounds global reserve upward without floating point loss',async()=>{
    for(const [micros,kopecks] of [[1,1],[10000,1],[10001,2],[Number.MAX_SAFE_INTEGER,900719925475]]){
      const e=vi.fn(async(r:FencedDispatchRequest)=>({...ok,reservedKopecks:r.minimumGlobalKopecks}));
      await createGlobalFencedDispatch(e)(a,{...g,maximumMicros:micros});
      expect(e.mock.calls[0][0].minimumGlobalKopecks).toBe(kopecks);
    }
  });
  it('rejects mismatched reservation or invalid payload before global execution',async()=>{
    const e=vi.fn(async()=>ok),d=createGlobalFencedDispatch(e);
    for(const patch of [{requestId:'wrong'},{requestHash:'bad'},{maximumMicros:0},{maximumMicros:Infinity},{provider:'other'},{model:'other'},{operation:'llm'},{currency:'USD'}])
      await expect(d(a,{...g,...patch} as CommittedFinanceGrant)).rejects.toThrow();
    const bad={...a,payload:'{}'};
    await expect(d(bad,{...g,requestHash:hashPaidAttempt(bad)})).rejects.toThrow();
    expect(e).not.toHaveBeenCalled();
  });
  it('denies when HOLD changes after both earlier reads',async()=>{
    const f=fixture();
    f.deps.readEngineHold.mockImplementationOnce(async()=>false).mockImplementationOnce(async()=>{f.setHold();return false;});
    expect(await runAdmittedProviderAttempt(a,f.deps)).toMatchObject({status:'unknown',reason:'provider_result_unknown_no_replay'});
    expect(f.effect).not.toHaveBeenCalled();
  });
  it('zero global cap denies even committed communication reservation',async()=>{
    const f=fixture();f.setCap(0);
    expect((await runAdmittedProviderAttempt(a,f.deps)).status).toBe('unknown');
    expect(f.effect).not.toHaveBeenCalled();expect(f.authorizeOnce).toHaveBeenCalledTimes(1);
  });
  it('fixture in-memory global claim forbids duplicate dispatch',async()=>{
    const f=fixture();
    const results=await Promise.all([runAdmittedProviderAttempt(a,f.deps),runAdmittedProviderAttempt(a,f.deps)]);
    expect(results.map(x=>x.status).sort()).toEqual(['completed','unknown']);expect(f.effect).toHaveBeenCalledTimes(1);
  });
  it('does not retry unknown executor outcome',async()=>{
    const f=fixture();f.execute.mockRejectedValueOnce(new Error('lost acknowledgement'));
    expect((await runAdmittedProviderAttempt(a,f.deps)).status).toBe('unknown');
    expect(f.execute).toHaveBeenCalledTimes(1);expect(f.effect).not.toHaveBeenCalled();
  });
  it('rejects wrong or insufficient receipt and malformed provider response',async()=>{
    for(const patch of [{requestId:'bad'},{requestHash:'bad'},{reservedKopecks:1},{globalReservationId:''},{wireVersion:'other'},{httpStatus:302},{contentType:'text/html'},{bytes:new Uint8Array(2097153)},{bytes:new Uint8Array([1,2,3,4])}]){
      const e=vi.fn(async()=>({...ok,...patch}));
      await expect(createGlobalFencedDispatch(e)(a,g)).rejects.toThrow();expect(e).toHaveBeenCalledTimes(1);
    }
  });
  it('does not let changed grant after validation alter result accounting',async()=>{
    const mutable={allowed:true,request_id:a.requestId,request_hash:hash,currency:'RUB',maximum_micros:g.maximumMicros,provider:a.provider,model:a.model,operation:a.operation};
    const dispatch=vi.fn(async(_:PreparedPaidAttempt,grant:CommittedFinanceGrant)=>{
      mutable.maximum_micros=1;expect(grant.maximumMicros).toBe(g.maximumMicros);return 1;
    });
    expect(await runAdmittedProviderAttempt(a,{readEngineHold:async()=>false,authorizeOnce:async()=>mutable,dispatchOnce:dispatch}))
      .toMatchObject({status:'completed',maximumMicros:g.maximumMicros});
  });
});


describe('composed postgres and global handoff (offline connection and executor fixtures)',()=>{
  function composed(options:{commit?:()=>Promise<{command:string;rows:unknown[]}>;release?:()=>void;holdAfterCommit?:boolean;deny?:boolean}={}){
    const events:string[]=[];
    const query=vi.fn(async(sql:string,values?:unknown[])=>{
      if(sql.startsWith('BEGIN')){events.push('begin');return {command:'BEGIN',rows:[]};}
      if(sql.startsWith('SELECT current_user'))return {command:'SELECT',rows:[{role:'service_role'}]};
      if(sql.startsWith('SELECT asi_comm_finance')){
        events.push('authorize');
        expect(values).toEqual([a.requestId,a.sessionId,a.rateId,hash,a.purpose,a.inputUnits,a.outputUnits]);
        return {command:'SELECT',rows:[{grant_json:JSON.stringify(options.deny?{allowed:false}:{allowed:true,request_id:a.requestId,request_hash:hash,currency:'RUB',maximum_micros:g.maximumMicros,provider:a.provider,model:a.model,operation:a.operation})}]};
      }
      if(sql==='COMMIT'){
        events.push('commit_started');
        const result=options.commit?await options.commit():{command:'COMMIT',rows:[]};
        events.push('commit_returned');return result;
      }
      throw new Error('unexpected SQL');
    });
    const release=vi.fn((destroy?:boolean)=>{events.push('release:'+destroy);options.release?.();});
    const conn:FinanceSqlConnection={query,release};
    const acquire=vi.fn(async()=>conn);
    const execute=vi.fn(async(r:FencedDispatchRequest)=>{
      events.push('global');
      expect(r.reservation).toEqual(g);expect(r.minimumGlobalKopecks).toBe(2);
      return ok;
    });
    const readEngineHold=vi.fn(async()=>false);
    if(options.holdAfterCommit)readEngineHold.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const deps={readEngineHold,authorizeOnce:createPostgresAuthorizeOnce(acquire),dispatchOnce:createGlobalFencedDispatch(execute)};
    return {events,execute,acquire,query,release,deps};
  }
  it('does not hand off while COMMIT is pending, then sends the bound grant exactly once',async()=>{
    let entered!:()=>void,finish!:(r:{command:string;rows:unknown[]})=>void;
    const commitEntered=new Promise<void>(r=>{entered=r;});
    const pending=new Promise<{command:string;rows:unknown[]}>(r=>{finish=r;});
    const f=composed({commit:()=>{entered();return pending;}});
    const result=runAdmittedProviderAttempt(a,f.deps);
    await commitEntered;
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.events).toEqual(['begin','authorize','commit_started']);
    finish({command:'COMMIT',rows:[]});
    expect(await result).toMatchObject({status:'completed',maximumMicros:g.maximumMicros});
    expect(f.events).toEqual(['begin','authorize','commit_started','commit_returned','release:false','global']);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it('never sends on an ambiguous commit acknowledgement',async()=>{
    const f=composed({commit:async()=>{throw new Error('lost acknowledgement');}});
    expect(await runAdmittedProviderAttempt(a,f.deps)).toMatchObject({status:'unknown',reason:'grant_result_unknown_no_replay'});
    expect(f.execute).not.toHaveBeenCalled();expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledWith(true);
  });
  it('never sends when COMMIT reports ROLLBACK',async()=>{
    const f=composed({commit:async()=>({command:'ROLLBACK',rows:[]})});
    expect((await runAdmittedProviderAttempt(a,f.deps)).status).toBe('unknown');
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('does not send if connection release fails after commit',async()=>{
    const f=composed({release:()=>{throw new Error('release failure');}});
    expect((await runAdmittedProviderAttempt(a,f.deps)).status).toBe('unknown');
    expect(f.execute).not.toHaveBeenCalled();expect(f.acquire).toHaveBeenCalledTimes(1);
  });
  it('does not send on committed financial denial or HOLD after COMMIT',async()=>{
    for(const options of [{deny:true},{holdAfterCommit:true}]){
      const f=composed(options);
      expect((await runAdmittedProviderAttempt(a,f.deps)).status).toBe('denied');
      expect(f.events).toContain('commit_returned');expect(f.execute).not.toHaveBeenCalled();
    }
  });
  it('does not retry or reverse the committed reservation when global acknowledgement is lost',async()=>{
    const f=composed();f.execute.mockRejectedValueOnce(new Error('lost global acknowledgement'));
    expect(await runAdmittedProviderAttempt(a,f.deps)).toMatchObject({status:'unknown',reason:'provider_result_unknown_no_replay'});
    expect(f.execute).toHaveBeenCalledTimes(1);expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(f.events).toEqual(['begin','authorize','commit_started','commit_returned','release:false']);
    expect(f.query.mock.calls.filter(([sql])=>sql==='COMMIT')).toHaveLength(1);
  });
});

import {WSS_WIRE_CONTRACT_VERSION} from '../global-fenced-dispatch';
import {prepareRussianSaluteSpeech,prepareSaluteSpeechAttempt,createSaluteSpeechAudioCollector,SALUTE_MAX_PCM_BYTES} from '../provider-wire-contract';
import {createPostgresClaimedExecutor} from '../comm-finance-dispatch-claim';
describe('SaluteSpeech through existing admission and claim boundary (offline)',()=>{
 const plan=prepareRussianSaluteSpeech('Здравствуйте! Меня зовут ASI.');
 const w:PreparedPaidAttempt={...a,provider:plan.provider,model:plan.model,payload:plan.payload,inputUnits:plan.utf8Bytes};
 const grant:CommittedFinanceGrant={...g,provider:w.provider,model:w.model,requestHash:hashPaidAttempt(w)};
 const receipt={status:'completed',requestId:w.requestId,requestHash:grant.requestHash,globalReservationId:'fixture-wss',reservedKopecks:2,wireVersion:WSS_WIRE_CONTRACT_VERSION,websocketStatus:'completed',contentType:'audio/pcm',bytes:new Uint8Array([0,1,2,3])};
 it('recomputes exact event and rejects understated units or injected fields',()=>{
   expect(prepareSaluteSpeechAttempt(w).payload).toBe(plan.payload);
   for(const changed of [{inputUnits:w.inputUnits-1},{outputUnits:1},{payload:JSON.stringify({...JSON.parse(w.payload),url:'https://example.com'})},{payload:w.payload.replace('Bab-Debate','Gli-Freespeech')},{payload:w.payload.replace('эй эс ай','ASI')}])
     expect(()=>prepareSaluteSpeechAttempt({...w,...changed})).toThrow();
 });
 it('passes committed exact WSS request through PG claim then existing global executor',async()=>{
   const events:string[]=[];
   const conn:FinanceSqlConnection={query:vi.fn(async(sql:string,values?:unknown[])=>{
     if(sql.startsWith('BEGIN'))return {command:'BEGIN',rows:[]};
     if(sql.startsWith('SELECT current_user'))return {command:'SELECT',rows:[{role:'asi_comm_dispatch_executor'}]};
     if(sql.includes('claim_committed_dispatch')){events.push('claim');expect(values).toEqual([w.requestId,grant.requestHash,w.provider,w.model,'tts',grant.maximumMicros]);return {command:'SELECT',rows:[{grant_json:JSON.stringify({allowed:true,request_id:w.requestId,request_hash:grant.requestHash,provider:w.provider,model:w.model,operation:'tts',currency:'RUB',maximum_micros:grant.maximumMicros})}]};}
     if(sql==='COMMIT'){events.push('commit');return {command:'COMMIT',rows:[]};}
     throw Error('unexpected SQL');
   }),release:()=>{events.push('release');}};
   const exec=vi.fn(async(r:FencedDispatchRequest)=>{events.push('global');expect(r.wireVersion).toBe(WSS_WIRE_CONTRACT_VERSION);expect(r.attempt).toEqual(w);return receipt;});
   const result=await createGlobalFencedDispatch(createPostgresClaimedExecutor(async()=>conn,exec))(w,grant) as Uint8Array;
   expect(events).toEqual(['claim','commit','release','global']);
   const b=Buffer.from(result);expect(b.toString('ascii',0,4)).toBe('RIFF');expect(b.readUInt32LE(24)).toBe(24000);expect(b.readUInt32LE(40)).toBe(4);
 });
 it('never sends invalid hash or undercounted payload to executor',async()=>{
   const e=vi.fn(async()=>receipt),d=createGlobalFencedDispatch(e);
   await expect(d(w,{...grant,requestHash:'bad'})).rejects.toThrow();
   const bad={...w,inputUnits:w.inputUnits-1};
   await expect(d(bad,{...grant,requestHash:hashPaidAttempt(bad)})).rejects.toThrow();
   expect(e).not.toHaveBeenCalled();
 });
 it('rejects HTTP receipts, partial PCM, and insufficient reservation without retry',async()=>{
   for(const patch of [{wireVersion:WIRE_CONTRACT_VERSION},{websocketStatus:undefined},{httpStatus:200},{contentType:'audio/mpeg'},{bytes:new Uint8Array([1])},{reservedKopecks:1}]){
     const e=vi.fn(async()=>({...receipt,...patch}));
     await expect(createGlobalFencedDispatch(e)(w,grant)).rejects.toThrow();
     expect(e).toHaveBeenCalledTimes(1);
   }
 });
 it('collects only complete bounded audio, never partial audio',()=>{
   const c=createSaluteSpeechAudioCollector();
   expect(c.push(JSON.stringify({type:'response.output_audio.delta',delta:'AAEC'}))).toBeUndefined();
   expect(c.push(JSON.stringify({type:'response.output_audio.delta',delta:'Aw=='}))).toBeUndefined();
   expect(c.push(JSON.stringify({type:'response.done',response:{status:'completed'}}))).toEqual(new Uint8Array([0,1,2,3]));
   expect(()=>c.push(JSON.stringify({type:'response.done',response:{status:'completed'}}))).toThrow();
 });
 it('fails terminally on invalid base64, provider error, empty or incomplete completion',()=>{
   for(const event of [{type:'response.output_audio.delta',delta:'AA==!'},{type:'error'},{type:'response.done',response:{status:'failed'}},{type:'response.done',response:{status:'completed'}}]){
     const c=createSaluteSpeechAudioCollector();expect(()=>c.push(JSON.stringify(event))).toThrow();
     expect(()=>c.push(JSON.stringify({type:'response.output_audio.delta',delta:'AAEC'}))).toThrow();
   }
   const c=createSaluteSpeechAudioCollector(),delta=Buffer.alloc(SALUTE_MAX_PCM_BYTES/2+2).toString('base64');
   c.push(JSON.stringify({type:'response.output_audio.delta',delta}));
   expect(()=>c.push(JSON.stringify({type:'response.output_audio.delta',delta}))).toThrow();
 });
});
