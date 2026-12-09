import {hashPaidAttempt,type CommittedFinanceGrant,type PreparedPaidAttempt} from './paid-provider-admission';
import {validateFencedWire,type AuthoritativeExecutor,type FencedDispatchRequest} from './global-fenced-dispatch';
import type {AcquireFinanceConnection,FinanceSqlConnection} from './comm-finance-postgres';

// Private executor role only. Never expose this to a browser/model or grant
// a login here. PostgreSQL claim is not the global Engine transport fence.
const CLAIM_SQL='SELECT asi_comm_finance.claim_committed_dispatch($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint)::text AS grant_json';
const unknown=():never=>{throw new Error('COMMITTED_DISPATCH_UNKNOWN_NO_REPLAY');};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);

function snapshot(input:FencedDispatchRequest):FencedDispatchRequest {
  const a:PreparedPaidAttempt=Object.freeze({...input.attempt});
  const g:CommittedFinanceGrant=Object.freeze({...input.reservation});
  if(!uuid(a.requestId)||!uuid(a.sessionId)||g.requestId!==a.requestId||
     g.requestHash!==hashPaidAttempt(a)||g.provider!==a.provider||g.model!==a.model||
     g.operation!==a.operation||g.currency!=='RUB'||
     !Number.isSafeInteger(g.maximumMicros)||g.maximumMicros<=0||

     input.minimumGlobalKopecks!==Number((BigInt(g.maximumMicros)+BigInt(9999))/BigInt(10000)))return unknown();
  const plan=validateFencedWire(a);
  if(input.wireVersion!==plan.version)return unknown();
  return Object.freeze({attempt:a,reservation:g,minimumGlobalKopecks:input.minimumGlobalKopecks,wireVersion:plan.version});
}

/** Executor-side independent read/claim on existing PostgreSQL reservation.
 * No global policy, provider transport, credentials or retry in this adapter.
 * A committed claim is consumed even if the global gate subsequently denies.
 */
export function createPostgresDispatchClaim(acquire:AcquireFinanceConnection) {
  return async(g:CommittedFinanceGrant):Promise<void>=>{
    let c:FinanceSqlConnection|undefined;
    let began=false,commitStarted=false,clean=false,allowed=false;
    try{
      c=await acquire();
      if((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command!=='BEGIN')return unknown();
      began=true;
      const who=await c.query('SELECT current_user::text AS role');
      if(who.command!=='SELECT'||who.rows.length!==1||
         (who.rows[0] as {role?:unknown}|null)?.role!=='asi_comm_dispatch_executor')return unknown();
      const result=await c.query(CLAIM_SQL,[g.requestId,g.requestHash,g.provider,g.model,g.operation,g.maximumMicros]);
      if(result.command!=='SELECT'||result.rows.length!==1)return unknown();
      const raw=(result.rows[0] as {grant_json?:unknown}|null)?.grant_json;
      if(typeof raw!=='string'||raw.length>8192)return unknown();
      const reply=JSON.parse(raw);
      if(!reply||typeof reply!=='object'||Array.isArray(reply)||typeof reply.allowed!=='boolean')return unknown();
      allowed=reply.allowed;
      if(allowed&&(reply.request_id!==g.requestId||reply.request_hash!==g.requestHash||
         reply.provider!==g.provider||reply.model!==g.model||reply.operation!==g.operation||
         reply.currency!==g.currency||reply.maximum_micros!==g.maximumMicros))return unknown();
      commitStarted=true;
      if((await c.query('COMMIT')).command!=='COMMIT')return unknown();
      clean=true;
    }catch{
      if(c&&began&&!commitStarted)try{await c.query('ROLLBACK');}catch{/* discard */}
      return unknown();
    }finally{
      if(c)try{c.release(!clean);}catch{return unknown();}
    }
    if(!allowed)return unknown();
  };
}

export function createPostgresClaimedExecutor(acquire:AcquireFinanceConnection,executeGlobal:AuthoritativeExecutor):AuthoritativeExecutor {
  const claim=createPostgresDispatchClaim(acquire);
  return async(input)=>{
    const req=snapshot(input);
    await claim(req.reservation);
    // The global runtime still enforces the Engine fence at the write.
    try{return await executeGlobal(req);}catch{return unknown();}
  };
}

/** Product-only transport lease. Commit the irreversible claim on a fresh
 * dedicated connection, then retain it through the locked transport. Keep the product gate
 * and guest/reservation locks until the single bounded transport settles.
 */
export async function withPostgresProductDispatchLock<T>(acquire:AcquireFinanceConnection,
 g:CommittedFinanceGrant,dispatch:(signal:AbortSignal)=>Promise<T>,clientSignal?:AbortSignal):Promise<T>{
  let c:FinanceSqlConnection|undefined,detach:(()=>void)|undefined;
  let began=false,clean=false,commitStarted=false;
  const controller=new AbortController();
  const abort=()=>controller.abort();
  clientSignal?.addEventListener("abort",abort,{once:true});
  if(clientSignal?.aborted)abort();
  const timeout=setTimeout(abort,90000);
  try{
    c=await acquire();
    if(typeof c.watchDisconnect!=='function')return unknown();
    detach=c.watchDisconnect(()=>controller.abort());
    if((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command!=='BEGIN')return unknown();
    began=true;
    const who=await c.query('SELECT current_user::text AS role');
    if(who.command!=='SELECT'||who.rows.length!==1||(who.rows[0] as {role?:unknown}|null)?.role!=='asi_comm_dispatch_executor')return unknown();
    controller.signal.throwIfAborted();
    const args=[g.requestId,g.requestHash,g.provider,g.model,g.operation,g.maximumMicros];
    const prepared=await c.query('SELECT asi_comm_finance.prepare_product_voice_dispatch($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint) AS prepared',args);
    if(prepared.command!=='SELECT'||prepared.rows.length!==1||(prepared.rows[0] as {prepared?:unknown}|null)?.prepared!==true)return unknown();
    // The start marker and claim survive rollback of the subsequent lock
    // transaction. The exact same backend must acquire that lock.
    commitStarted=true;
    if((await c.query('COMMIT')).command!=='COMMIT')return unknown();
    began=false;commitStarted=false;
    controller.signal.throwIfAborted();
    if((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command!=='BEGIN')return unknown();
    began=true;
    const result=await c.query('SELECT asi_comm_finance.lock_claimed_voice_dispatch($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint) AS locked',
      [g.requestId,g.requestHash,g.provider,g.model,g.operation,g.maximumMicros]);
    if(result.command!=='SELECT'||result.rows.length!==1||(result.rows[0] as {locked?:unknown}|null)?.locked!==true)return unknown();
    controller.signal.throwIfAborted();
    let value:T|undefined,failed=false;
    try{value=await dispatch(controller.signal);controller.signal.throwIfAborted();}
    catch{failed=true;}
    // Release the product gate only after transport settles. The earlier
    // committed start marker is irreversible, even if this COMMIT fails.
    commitStarted=true;
    if((await c.query('COMMIT')).command!=='COMMIT')return unknown();
    clean=true;
    if(failed||controller.signal.aborted)return unknown();
    return value as T;
  }catch{return unknown();}
  finally{
    clearTimeout(timeout);
    clientSignal?.removeEventListener("abort",abort);
    if(c&&began&&!commitStarted)try{await c.query('ROLLBACK');}catch{/* discard */}
    if(detach)try{detach();}catch{clean=false;}
    if(c)try{c.release(true);}catch{return unknown();}
  }
}
