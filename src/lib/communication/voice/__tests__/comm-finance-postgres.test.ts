import {describe,it,expect,vi} from 'vitest';
import {createPostgresAuthorizeOnce,type FinanceSqlConnection} from '../comm-finance-postgres';
import {hashPaidAttempt,runAdmittedProviderAttempt,type AdmissionRequest,type PreparedPaidAttempt} from '../paid-provider-admission';

const a:PreparedPaidAttempt={requestId:'30000000-0000-4000-8000-000000000001',sessionId:'00000000-0000-4000-8000-000000000001',rateId:'fixture',provider:'elevenlabs',model:'eleven_v4_turbo',operation:'tts',purpose:'regular',inputUnits:5,outputUnits:0,payload:'{"fixture":true}'};
const r:AdmissionRequest={requestId:a.requestId,sessionId:a.sessionId,rateId:a.rateId,requestHash:hashPaidAttempt(a),purpose:a.purpose,inputUnits:a.inputUnits,outputUnits:a.outputUnits};
const g={allowed:true,request_id:r.requestId,request_hash:r.requestHash,currency:'RUB',maximum_micros:50,provider:a.provider,model:a.model,operation:a.operation};
function fixture(options:{role?:string;grant?:unknown;fail?:string;commitCommand?:string}={}){
  const events:string[]=[];
  const query=vi.fn(async(sql:string,values?:unknown[])=>{
    const cmd=sql.startsWith('BEGIN')?'BEGIN':sql.startsWith('SELECT current_user')?'ROLE':sql.startsWith('SELECT asi_comm_finance')?'AUTHORIZE':sql;
    events.push(cmd);
    if(options.fail===cmd)throw new Error('private database error');
    if(cmd==='ROLE')return {command:'SELECT',rows:[{role:options.role??'service_role'}]};
    if(cmd==='AUTHORIZE')return {command:'SELECT',rows:[{grant_json:JSON.stringify(options.grant??g)}]};
    return {command:cmd==='COMMIT'?(options.commitCommand??'COMMIT'):cmd,rows:[]};
  });
  const release=vi.fn((destroy?:boolean)=>{events.push('release:'+destroy);});
  const conn:FinanceSqlConnection={query,release};
  const acquire=vi.fn(async()=>conn);
  const authorize=createPostgresAuthorizeOnce(acquire);
  return {query,release,events,acquire,authorize};
}
describe('postgres authorization adapter (no network)',()=>{
  it('uses bound parameters and returns grant only after committed transaction',async()=>{
    const f=fixture();expect(await f.authorize(r)).toEqual(g);
    expect(f.events).toEqual(['BEGIN','ROLE','AUTHORIZE','COMMIT','release:false']);
    expect(f.query.mock.calls[2][1]).toEqual([r.requestId,r.sessionId,r.rateId,r.requestHash,r.purpose,r.inputUnits,r.outputUnits]);
    expect(f.query.mock.calls[2][0]).toContain('$7::bigint');
  });
  it('rejects invalid requests without acquiring a connection',async()=>{
    const f=fixture();expect(await f.authorize({...r,inputUnits:-1})).toEqual({allowed:false});expect(f.acquire).not.toHaveBeenCalled();
  });
  it('commits normal denial without dispatching',async()=>{
    const f=fixture({grant:{allowed:false,reason:'cap'}});
    expect(await f.authorize(r)).toEqual({allowed:false});expect(f.events).toContain('COMMIT');
  });
  it('rejects non-service role before calling finance function',async()=>{
    const f=fixture({role:'postgres'});
    await expect(f.authorize(r)).rejects.toThrow('FINANCE_AUTHORIZATION_UNKNOWN_NO_REPLAY');
    expect(f.events).toEqual(['BEGIN','ROLE','ROLLBACK','release:true']);
  });
  it('rolls back malformed grant and discards connection',async()=>{
    const f=fixture({grant:{...g,maximum_micros:Number.MAX_SAFE_INTEGER+1}});
    await expect(f.authorize(r)).rejects.toThrow('FINANCE_AUTHORIZATION_UNKNOWN_NO_REPLAY');
    expect(f.events).toEqual(['BEGIN','ROLE','AUTHORIZE','ROLLBACK','release:true']);
  });
  it('rejects mismatched hash before commit',async()=>{
    const f=fixture({grant:{...g,request_hash:'b'.repeat(64)}});
    await expect(f.authorize(r)).rejects.toThrow();expect(f.events).not.toContain('COMMIT');
  });
  it('never retries ambiguous COMMIT or reports success',async()=>{
    const f=fixture({fail:'COMMIT'});
    await expect(f.authorize(r)).rejects.toThrow('FINANCE_AUTHORIZATION_UNKNOWN_NO_REPLAY');
    expect(f.events).toEqual(['BEGIN','ROLE','AUTHORIZE','COMMIT','release:true']);expect(f.acquire).toHaveBeenCalledTimes(1);
  });
  it('rejects COMMIT reported as rollback',async()=>{
    const f=fixture({commitCommand:'ROLLBACK'});
    await expect(f.authorize(r)).rejects.toThrow();expect(f.release).toHaveBeenCalledWith(true);
  });
  it('snapshots input before connection await',async()=>{
    const f=fixture();const mutable={...r};const promise=f.authorize(mutable);mutable.inputUnits=999;
    await promise;expect(f.query.mock.calls[2][1]?.[5]).toBe(r.inputUnits);
  });
  it('does not dispatch on unknown database result through application boundary',async()=>{
    const f=fixture({fail:'COMMIT'});const dispatch=vi.fn(async()=>1);
    expect(await runAdmittedProviderAttempt(a,{readEngineHold:async()=>false,authorizeOnce:f.authorize,dispatchOnce:dispatch}))
      .toMatchObject({status:'unknown',reason:'grant_result_unknown_no_replay'});
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('dispatches only after confirmed commit and both existing HOLD observations',async()=>{
    const f=fixture();const dispatch=vi.fn(async()=>{expect(f.events).toContain('COMMIT');expect(f.events).toContain('release:false');return 1;});
    const hold=vi.fn(async()=>false);
    expect(await runAdmittedProviderAttempt(a,{readEngineHold:hold,authorizeOnce:f.authorize,dispatchOnce:dispatch}))
      .toMatchObject({status:'completed',value:1,maximumMicros:50});
    expect(hold).toHaveBeenCalledTimes(2);expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

import {createPostgresVerifyGuestBinding} from '../comm-finance-postgres';
import {createHash} from 'node:crypto';
describe('authoritative guest binding verification',()=>{
 const b={sessionId:r.sessionId,accountId:'10000000-0000-4000-8000-000000000001',guestId:'guest-1',
  propertyId:'property-1',reservationId:'booking-1',channel:'telegram' as const,authenticatedExternalRef:'42',updateId:7};
 function setup(role='service_role',verified:unknown=true,commit='COMMIT'){
  const q=vi.fn(async(sql:string,_values?:unknown[])=>{
   if(sql.startsWith('BEGIN'))return {command:'BEGIN',rows:[]};
   if(sql.startsWith('SELECT current_user'))return {command:'SELECT',rows:[{role}]};
   if(sql.includes('verify_guest_binding'))return {command:'SELECT',rows:[{verified}]};
   return {command:sql==='COMMIT'?commit:sql,rows:[]};
  });
  const release=vi.fn();const acquire=vi.fn(async()=>({query:q,release}));
  return {q,release,acquire,verify:createPostgresVerifyGuestBinding(acquire)};
 }
 it('checks exact binding with only a hashed external ref and confirmed commit',async()=>{
   const f=setup();expect(await f.verify(b)).toBe(true);
   expect(f.q.mock.calls[2][1]).toEqual([b.sessionId,b.accountId,b.guestId,b.propertyId,b.reservationId,b.channel,
     createHash('sha256').update(JSON.stringify([b.accountId,b.channel,b.authenticatedExternalRef])).digest('hex')]);
   expect(f.q.mock.calls[3][0]).toBe('COMMIT');expect(f.release).toHaveBeenCalledWith(false);
 });
 it('fails closed on denial, wrong role, malformed reply or ambiguous commit',async()=>{
   for(const f of [setup('service_role',false),setup('postgres'),setup('service_role','true'),setup('service_role',true,'ROLLBACK')])
     expect(await f.verify(b)).toBe(false);
 });
 it('rejects invalid IDs without a DB lookup',async()=>{
   const f=setup();expect(await f.verify({...b,accountId:'bad'})).toBe(false);expect(f.acquire).not.toHaveBeenCalled();
 });
});
