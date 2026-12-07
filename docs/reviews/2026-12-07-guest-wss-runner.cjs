'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto'),{execFileSync}=require('node:child_process');
const {Pool}=require('/home/administrator/strigunov-work/node_modules/pg');
const {runAdmittedProviderAttempt,hashPaidAttempt}=require('./paid-provider-admission');
const {createPostgresAuthorizeOnce,createPostgresVerifyGuestBinding}=require('./comm-finance-postgres');
const {createPostgresClaimedExecutor}=require('./comm-finance-dispatch-claim');
const {createGlobalFencedDispatch,WSS_WIRE_CONTRACT_VERSION}=require('./global-fenced-dispatch');
const {prepareRussianSaluteSpeech,serializeSaluteSpeechWire}=require('./provider-wire-contract');
const sock=path.join(__dirname,'pgsocket'),pool=user=>new Pool({host:sock,user,database:'postgres',max:4,connectionTimeoutMillis:3000,statement_timeout:5000,query_timeout:6000});
const author=pool('fixture_authorizer'),executor=pool('fixture_executor'),admin=pool('postgres');
function acquire(p,role){return async()=>{const c=await p.connect();try{await c.query('SET ROLE '+role);return c;}catch(e){c.release(true);throw e;}};}
const authorAcquire=acquire(author,'service_role'),claimAcquire=acquire(executor,'asi_comm_dispatch_executor');
const authorizeOnce=createPostgresAuthorizeOnce(authorAcquire),verify=createPostgresVerifyGuestBinding(authorAcquire);
const sessionId='20000000-0000-4000-8000-000000000001',accountId='10000000-0000-4000-8000-000000000001';
const binding={sessionId,accountId,guestId:'guest-1',propertyId:'property-1',reservationId:'booking-1',channel:'telegram',authenticatedExternalRef:'42',updateId:7};
const checks={};
function check(name,condition){checks[name]=Boolean(condition);console.log(condition?'PASS':'FAIL',name);assert.ok(condition,name);}
function engine(scenario,action,extra={}){
 return JSON.parse(execFileSync('/usr/bin/python3',[path.join(__dirname,'salute-wss-local-transport.py')],{input:JSON.stringify({scenario,action,...extra}),encoding:'utf8',timeout:18000,maxBuffer:4*1024*1024,stdio:['pipe','pipe','pipe']}));
}
function fixture(scenario,mode='normal',cap=1000,beforeClaim){
 engine(scenario,'init',{cap});
 const execute=async(req)=>{
   const w=await serializeSaluteSpeechWire(req.attempt);
   const r=engine(scenario,'dispatch',{request:req,wire:{...w,body:Buffer.from(w.body).toString('base64')},mode});
   return {...r,bytes:new Uint8Array(Buffer.from(r.bytes,'base64'))};
 };
 const claim=createPostgresClaimedExecutor(claimAcquire,execute);
 const dispatch=createGlobalFencedDispatch(beforeClaim?async req=>{await beforeClaim();return claim(req);}:claim);
 return {claim,deps:{readEngineHold:async()=>engine(scenario,'status').paused,authorizeOnce,dispatchOnce:dispatch},status:()=>engine(scenario,'status')};
}
function attempt(voice='Elena'){
 const p=prepareRussianSaluteSpeech('Здравствуйте, ASI.',voice);
 return {requestId:randomUUID(),sessionId,rateId:'rate',provider:p.provider,model:p.model,operation:'tts',purpose:'regular',inputUnits:p.utf8Bytes,outputUnits:0,payload:p.payload};
}
async function pgrow(a){return (await admin.query('SELECT request_hash,maximum_micros::text,charged_micros::text,dispatch_claimed_at,settled_at FROM asi_comm_finance.attempt WHERE request_id=$1',[a.requestId])).rows[0];}
function retained(row,a,claimed=true){return row&&row.request_hash===hashPaidAttempt(a)&&row.maximum_micros===row.charged_micros&&Boolean(row.dispatch_claimed_at)===claimed&&row.settled_at===null;}
async function main(){
 check('actual_node_postgres_binding_verified',await verify(binding));
 check('wrong_guest_ref_denied',!(await verify({...binding,authenticatedExternalRef:'43'})));
 check('wrong_booking_denied',!(await verify({...binding,reservationId:'other'})));
 await admin.query('UPDATE asi_comm_finance.gate SET hold=true');
 try{check('actual_pg_hold_denies_verifier',!(await verify(binding)));}finally{await admin.query('UPDATE asi_comm_finance.gate SET hold=false');}
 const f=fixture('normal'),a=attempt(),r=await runAdmittedProviderAttempt(a,f.deps);
 const bytes=r.status==='completed'?Buffer.from(r.value):Buffer.alloc(0);
 check('real_pg_to_wss_to_complete_pcm_wav',r.status==='completed'&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.readUInt32LE(24)===24000&&bytes.subarray(44).equals(Buffer.from([0,1,2,3]))&&retained(await pgrow(a),a));
 check('masked_text_fragmented_audio_and_ping_pong',f.status().received===1&&f.status().upgrade===1&&f.status().pong===1&&f.status().claims===1);
 check('same_request_no_replay',(await runAdmittedProviderAttempt(a,f.deps)).status==='denied'&&f.status().received===1);
 const concurrent=fixture('concurrent'),a2=attempt('Anna'),rr=await Promise.all([runAdmittedProviderAttempt(a2,concurrent.deps),runAdmittedProviderAttempt(a2,concurrent.deps)]);
 check('concurrent_one_actual_frame',rr.filter(x=>x.status==='completed').length===1&&concurrent.status().received===1&&concurrent.status().claims===1);
 const pgRevoked=fixture('pg-revoked','normal',1000,async()=>admin.query('UPDATE public.guest_memory_channel_bindings SET verified_at=clock_timestamp() WHERE account_id=$1',[accountId]));
 const a3=attempt();
 try{
  const x=await runAdmittedProviderAttempt(a3,pgRevoked.deps);
  check('revoked_channel_proof_after_pg_reserve_no_upgrade',x.status==='unknown'&&pgRevoked.status().upgrade===0&&retained(await pgrow(a3),a3,false));
 }finally{await admin.query('UPDATE public.guest_memory_channel_bindings SET verified_at=(SELECT guest_proof_at FROM asi_comm_finance.session_binding WHERE id=$1) WHERE account_id=$2',[sessionId,accountId]);}
 const pgHold=fixture('pg-hold','normal',1000,async()=>admin.query('UPDATE asi_comm_finance.gate SET hold=true'));
 const a4=attempt();
 try{const x=await runAdmittedProviderAttempt(a4,pgHold.deps);check('pg_hold_after_reserve_no_upgrade',x.status==='unknown'&&pgHold.status().upgrade===0&&retained(await pgrow(a4),a4,false));}
 finally{await admin.query('UPDATE asi_comm_finance.gate SET hold=false');}
 for(const [mode,up,received] of [['hold-after-claim',0,0],['hold-between',1,0],['bad-upgrade',1,0],['cancel-before-text',1,0],['lost',1,1],['bad-id',1,1],['partial',1,1],['deadline',1,1]]){
  const ff=fixture(mode,mode),aa=attempt(),result=await runAdmittedProviderAttempt(aa,ff.deps),st=ff.status();
  check(mode+'_no_success_no_replay',result.status==='unknown'&&st.upgrade===up&&st.received===received&&retained(await pgrow(aa),aa)&&
   (mode==='hold-after-claim'||(st.calls.length===1&&st.calls[0][4]==='UNKNOWN_HELD'&&st.paused)));
  if(mode==='lost')check('lost_no_replay',(await runAdmittedProviderAttempt(aa,ff.deps)).status==='denied'&&ff.status().received===1);
 }
 const z=fixture('zero','normal',0),az=attempt(),zr=await runAdmittedProviderAttempt(az,z.deps);
 check('zero_global_cap_no_upgrade',zr.status!=='completed'&&z.status().upgrade===0);
 fs.writeFileSync(path.join(__dirname,'WSS-RESULT.json'),JSON.stringify({checks,production_ready:false,notes:'real PostgreSQL, actual compiled TypeScript, copied SQLite StopCock, loopback TLS WSS with synthetic response, no external traffic'},null,2));
 console.log('RESULT_WSS',Object.values(checks).filter(Boolean).length,'/',Object.keys(checks).length);
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{await Promise.all([author.end(),executor.end(),admin.end()]);});
