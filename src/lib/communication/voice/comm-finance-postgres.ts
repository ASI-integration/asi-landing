import type {AdmissionRequest} from './paid-provider-admission';

/**
 * Adapter for the existing PostgreSQL authorize_once RPC. The trusted server
 * supplies a dedicated least-privilege connection; this module neither creates
 * a pool nor reads credentials. A grant is usable only after COMMIT is known.
 * It does not implement the Engine global dispatch fence or enable paid calls.
 */
export interface FinanceSqlConnection {
  query(sql: string, values?: unknown[]): Promise<{command:string; rows:unknown[]}>;
  release(destroy?:boolean):void;
  /** Required for a live product transport: abort on loss of the pinned connection. */
  watchDisconnect?(listener:()=>void):()=>void;
}
export type AcquireFinanceConnection=()=>Promise<FinanceSqlConnection>;

const AUTHORIZE_SQL=
  'SELECT asi_comm_finance.authorize_once($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::bigint,$7::bigint)::text AS grant_json';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const validUnits=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1_000_000_000;
function validRequest(r:AdmissionRequest):boolean {
  return !!r&&uuid(r.requestId)&&uuid(r.sessionId)&&typeof r.rateId==='string'&&r.rateId.length>0&&r.rateId.length<=160&&
    r.rateId.trim()===r.rateId&&typeof r.requestHash==='string'&&/^[a-f0-9]{64}$/.test(r.requestHash)&&
    ['regular','service_reserve','emergency_reserve','public_onboarding'].includes(r.purpose)&&
    validUnits(r.inputUnits)&&r.inputUnits>0&&validUnits(r.outputUnits);
}
function decode(rows:unknown[],r:AdmissionRequest):Record<string,unknown>{
  if(!Array.isArray(rows)||rows.length!==1||!rows[0]||typeof rows[0]!=='object')throw new Error('invalid');
  const raw=(rows[0] as Record<string,unknown>).grant_json;
  if(typeof raw!=='string'||raw.length>8192)throw new Error('invalid');
  const g=JSON.parse(raw);
  if(!g||typeof g!=='object'||Array.isArray(g)||typeof g.allowed!=='boolean')throw new Error('invalid');
  if(!g.allowed)return {allowed:false};
  if(g.request_id!==r.requestId||g.request_hash!==r.requestHash||g.currency!=='RUB'||
     typeof g.maximum_micros!=='number'||!Number.isSafeInteger(g.maximum_micros)||g.maximum_micros<=0||
     typeof g.provider!=='string'||!g.provider||typeof g.model!=='string'||!g.model||
     !['stt','llm','tts'].includes(g.operation))throw new Error('invalid');
  // Return only the established grant shape. The caller also checks provider,
  // model and operation against the original immutable attempt.
  return {allowed:true,request_id:g.request_id,request_hash:g.request_hash,
    currency:'RUB',maximum_micros:g.maximum_micros,provider:g.provider,model:g.model,operation:g.operation};
}
export function createPostgresAuthorizeOnce(acquire:AcquireFinanceConnection){
  return async (input:AdmissionRequest):Promise<unknown>=>{
    // Snapshot values before the first await; never read mutable input later.
    if(!validRequest(input))return {allowed:false};
    const r:AdmissionRequest=Object.freeze({
      requestId:input.requestId,sessionId:input.sessionId,rateId:input.rateId,
      requestHash:input.requestHash,purpose:input.purpose,inputUnits:input.inputUnits,outputUnits:input.outputUnits,
    });
    let c:FinanceSqlConnection|undefined;
    let began=false,commitStarted=false,clean=false;
    try{
      c=await acquire();
      if((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command!=='BEGIN')throw new Error('begin');
      began=true;
      // Refuse to operate as postgres/admin. Connection provisioning is external.
      const who=await c.query('SELECT current_user::text AS role');
      if(who.rows.length!==1||(who.rows[0] as {role?:unknown}|null)?.role!=='service_role')throw new Error('role');
      const result=await c.query(AUTHORIZE_SQL,[r.requestId,r.sessionId,r.rateId,r.requestHash,r.purpose,r.inputUnits,r.outputUnits]);
      if(result.command!=='SELECT')throw new Error('query');
      const grant=decode(result.rows,r);
      commitStarted=true;
      if((await c.query('COMMIT')).command!=='COMMIT')throw new Error('commit');
      clean=true;
      return grant;
    }catch{
      // Ambiguous COMMIT must never be retried, refunded or treated as a denial
      // without accounting. The outer boundary maps exceptions to UNKNOWN_NO_REPLAY.
      if(c&&began&&!commitStarted){try{await c.query('ROLLBACK');}catch{/* discard connection */}}
      throw new Error('FINANCE_AUTHORIZATION_UNKNOWN_NO_REPLAY');
    }finally{
      if(c)try{c.release(!clean);}catch{throw new Error('FINANCE_CONNECTION_RELEASE_UNKNOWN_NO_REPLAY');}
    }
  };
}

/** Private server-only binding verifier. The DB checks exact scope and the
 * current pinned channel proof, not a caller's assertion of ownership.
 * The existing SQL authorizer and executor claim independently recheck it.
 * A verified inbound receipt is still mandatory outside this interface. */
export type GuestFinanceScope = Readonly<{
  sessionId:string;accountId:string;guestId:string;propertyId:string;reservationId:string;
  channel:'telegram';authenticatedExternalRef:string;
}>;
export type GuestFinanceBinding = GuestFinanceScope & Readonly<{updateId:number}>;
const VERIFY_BINDING_SQL='SELECT asi_comm_finance.verify_guest_binding($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::text,$7::text) AS verified';
export function createPostgresVerifyGuestScope(acquire:AcquireFinanceConnection){
  return async(input:GuestFinanceScope):Promise<boolean>=>{
    if(!input||!uuid(input.sessionId)||!uuid(input.accountId)||input.channel!=='telegram'||
       !/^[1-9][0-9]{0,15}$/.test(input.authenticatedExternalRef)||!Number.isSafeInteger(Number(input.authenticatedExternalRef))||
       ![[input.guestId,120],[input.propertyId,160],[input.reservationId,160]].every(([v,n])=>
         typeof v==='string'&&v.length>0&&v.length<=Number(n)&&v.trim()===v&&!/\s/u.test(v)))return false;
    const b=Object.freeze({...input});
    let c:FinanceSqlConnection|undefined, began=false, committing=false, clean=false, allowed=false;
    try{
      const {createHash}=await import('node:crypto');
      const hash=createHash('sha256').update(JSON.stringify([b.accountId,b.channel,b.authenticatedExternalRef])).digest('hex');
      c=await acquire();
      if((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command!=='BEGIN')throw Error('begin');
      began=true;
      const who=await c.query('SELECT current_user::text AS role');
      if(who.command!=='SELECT'||who.rows.length!==1||(who.rows[0] as {role?:unknown}|null)?.role!=='service_role')throw Error('role');
      const r=await c.query(VERIFY_BINDING_SQL,[b.sessionId,b.accountId,b.guestId,b.propertyId,b.reservationId,b.channel,hash]);
      if(r.command!=='SELECT'||r.rows.length!==1||typeof (r.rows[0] as {verified?:unknown}|null)?.verified!=='boolean')throw Error('result');
      allowed=(r.rows[0] as {verified:boolean}).verified;
      committing=true;
      if((await c.query('COMMIT')).command!=='COMMIT')throw Error('commit');
      clean=true;
    }catch{
      if(c&&began&&!committing)try{await c.query('ROLLBACK');}catch{/* discard */}
      allowed=false;
    }finally{
      if(c)try{c.release(!clean);}catch{allowed=false;}
    }
    return clean&&allowed;
  };
}

export function createPostgresVerifyGuestBinding(acquire:AcquireFinanceConnection){
  const verify=createPostgresVerifyGuestScope(acquire);
  return async(input:GuestFinanceBinding):Promise<boolean>=>{
    if(!input||!Number.isSafeInteger(input.updateId)||input.updateId<0)return false;
    return verify(input);
  };
}
