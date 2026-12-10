import {createHash} from 'node:crypto';
import {Client} from 'pg';
import WebSocket from 'ws';
import {bindGuestProductVoiceFinance,type ProductVoiceRuntime,type ProductVoiceTransports} from './paid-provider-admission';
import {type AcquireFinanceConnection,type GuestFinanceScope} from './comm-finance-postgres';
import {DEFAULT_PUBLIC_STT_BUDGET_DIR,initializePublicSttBudget} from './public-stt-budget';
import {productCloudWhisperConfig,productSaluteConfig} from './product-salute-config';

type CabinetGuest=Omit<GuestFinanceScope,'sessionId'>;
type Operation='stt'|'tts';
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const denied=():never=>{throw Error('CABINET_PRODUCT_VOICE_UNAVAILABLE');};

/** Dedicated, pinned product-ledger connection. Never borrow the Engine DB,
 * an admin connection, the public Supabase HTTP client or a transaction pool.
 * TLS and login/role provisioning are mandatory deployment prerequisites.
 */
function acquireProductConnection(dsn:string,role:'service_role'|'asi_comm_dispatch_executor'):AcquireFinanceConnection{
  return async()=>{
    const u=new URL(dsn);
    if(!['postgres:','postgresql:'].includes(u.protocol)||!u.hostname||!u.username||!u.password||u.search||u.hash||u.pathname.length<2)return denied();
    const client=new Client({
      host:u.hostname,port:u.port?Number(u.port):5432,
      user:decodeURIComponent(u.username),password:decodeURIComponent(u.password),
      database:decodeURIComponent(u.pathname.slice(1)),
      ssl:{rejectUnauthorized:true},connectionTimeoutMillis:5000,
      statement_timeout:5000,idle_in_transaction_session_timeout:120000,
      keepAlive:true,keepAliveInitialDelayMillis:1000,
    });
    let lost=false;
    const disconnected=new Set<()=>void>();
    const fail=()=>{lost=true;for(const listener of disconnected)listener();};
    client.on('error',fail);client.on('end',fail);
    try{
      await client.connect();
      // The login must already have this membership. No privilege is granted here.
      await client.query(role==='service_role'?'SET ROLE service_role':'SET ROLE asi_comm_dispatch_executor');
    }catch{await client.end().catch(()=>undefined);return denied();}
    return {
      async query(sql,values){
        if(lost)return denied();
        const r=await client.query(sql,values);
        if(lost)return denied();
        return {command:r.command,rows:r.rows};
      },
      watchDisconnect(listener){disconnected.add(listener);if(lost)listener();return()=>{disconnected.delete(listener);};},
      release(){void client.end().catch(()=>undefined);},
    };
  };
}
async function resolveSession(acquire:AcquireFinanceConnection,scope:CabinetGuest):Promise<string|null>{
  const c=await acquire();
  let began=false,committed=false;
  try{
    if((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command!=='BEGIN')return null;
    began=true;
    const who=await c.query('SELECT current_user::text AS role');
    if(who.command!=='SELECT'||who.rows.length!==1||(who.rows[0] as {role?:unknown}|null)?.role!=='service_role')return null;
    const hash=createHash('sha256').update(JSON.stringify([scope.accountId,scope.channel,scope.authenticatedExternalRef])).digest('hex');
    const r=await c.query('SELECT asi_comm_finance.resolve_guest_voice_session($1::uuid,$2::text,$3::text,$4::text,$5::text)::text AS session_id',
      [scope.accountId,scope.guestId,scope.propertyId,scope.reservationId,hash]);
    if(r.command!=='SELECT'||r.rows.length!==1)return null;
    const sessionId=(r.rows[0] as {session_id?:unknown}|null)?.session_id;
    committed=(await c.query('COMMIT')).command==='COMMIT';
    return committed&&uuid(sessionId)?sessionId:null;
  }finally{
    if(began&&!committed)try{await c.query('ROLLBACK');}catch{/* discard */}
    c.release(!committed);
  }
}

/** Stable per exact review and content; an ambiguous previous attempt is not
 * retried by creating a new UUID. IDs and rate selection are server-derived. */
function attemptId(scope:GuestFinanceScope,reviewId:string,operation:Operation,contentHash:string):string{
  const b=createHash('sha256').update(JSON.stringify([
    'cabinet-product-voice-v1',scope.sessionId,scope.accountId,scope.guestId,
    scope.propertyId,scope.reservationId,reviewId,operation,contentHash,
  ])).digest().subarray(0,16);
  b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
  const h=b.toString('hex');return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}

async function boundedResponse(response:Response,limit:number,signal:AbortSignal){
  if(!response.body)return denied();
  const reader=response.body.getReader(),parts:Uint8Array[]=[];
  let size=0;
  try{
    for(;;){
      signal.throwIfAborted();
      const r=await reader.read();
      if(r.done)break;
      size+=r.value.byteLength;if(size>limit)return denied();
      parts.push(r.value);
    }
    signal.throwIfAborted();
    return {status:response.status,contentType:response.headers.get('content-type')??'',bytes:new Uint8Array(Buffer.concat(parts,size))};
  }finally{await reader.cancel().catch(()=>undefined);}
}

/** Fixed endpoint, one upgrade, one application event. No redirects, retries,
 * alternate providers or unbounded event buffering. The caller retains the
 * product PostgreSQL lock until this generator terminates.
 */
async function* saluteEvents(wire:Parameters<ProductVoiceTransports['saluteTts']>[0],signal:AbortSignal,key:string):AsyncGenerator<string>{
  signal.throwIfAborted();
  if(wire.endpoint!=='wss://foundation-models.api.cloud.ru/v1/realtime'||wire.authKind!=='bearer')return denied();
  const ws=new WebSocket(wire.endpoint,{
    headers:{Authorization:'Bearer '+key},followRedirects:false,
    handshakeTimeout:10000,perMessageDeflate:false,maxPayload:4*1024*1024,
    rejectUnauthorized:true,
  });
  const queue:string[]=[];
  let bytes=0,count=0,ended=false,failed=false,sent=false;
  let wake:(()=>void)|undefined;
  const notify=()=>{const f=wake;wake=undefined;f?.();};
  const stop=()=>{if(ended)return;failed=true;ended=true;ws.terminate();notify();};
  const close=()=>{ended=true;notify();};
  ws.on('error',stop);ws.on('close',close);
  signal.addEventListener('abort',stop,{once:true});
  ws.once('open',()=>{
    if(signal.aborted||sent||ended){stop();return;}
    sent=true;
    try{ws.send(wire.payload,{binary:false},err=>{if(err)stop();});}catch{stop();}
  });
  ws.on('message',(data,isBinary)=>{
    if(!sent||isBinary||ended||signal.aborted){stop();return;}
    const raw=Buffer.isBuffer(data)?data:Array.isArray(data)?Buffer.concat(data):Buffer.from(data);
    bytes+=raw.byteLength;
    if(++count>4096||bytes>8*1024*1024){stop();return;}
    queue.push(raw.toString('utf8'));notify();
  });
  try{
    for(;;){
      signal.throwIfAborted();
      if(failed)return denied();
      if(queue.length){yield queue.shift()!;continue;}
      if(ended)break;
      await new Promise<void>(resolve=>{wake=resolve;});
    }
  }finally{
    signal.removeEventListener('abort',stop);
    ws.terminate();queue.length=0;
  }
}
function transports():ProductVoiceTransports{
  return {
    async cloudWhisper(wire,signal){
      const config=productCloudWhisperConfig();
      if(!config||wire.endpoint!=='https://foundation-models.api.cloud.ru/v1/audio/transcriptions'||!(wire.body instanceof FormData))return denied();
      signal.throwIfAborted();
      const response=await fetch(wire.endpoint,{method:'POST',headers:{Authorization:'Bearer '+config.key,Accept:'application/json'},body:wire.body,signal,redirect:'error',cache:'no-store'});
      return boundedResponse(response,wire.maxResponseBytes,signal);
    },
    // The owner-selected recognizer is Cloud.ru Whisper. Do not silently use
    // another credential/provider when the selected route is unavailable.
    async saluteStt(){return denied();},
    async *saluteTts(wire,signal){
      const config=productSaluteConfig();
      if(!config||config.voice!=='Elena')return denied();
      yield* saluteEvents(wire,signal,config.key);
    },
  };
}

/** Resolve a real, pre-provisioned scope only. With absent deployment config,
 * old sessions or denied finance, the cabinet continues its text preview.
 * This module does not provision rates, caps, consent, DB logins or bindings.
 */
export async function resolveCabinetProductVoice(input:Readonly<{
  guest:CabinetGuest;reviewId:string;operation:Operation;contentHash:string;
  verifyContext:()=>Promise<boolean>;signal?:AbortSignal;
}>):Promise<ProductVoiceRuntime|undefined>{
  if(input.signal?.aborted||process.env.COMM_CABINET_PRODUCT_VOICE_ENABLED!=='1')return undefined;
  try{
    const authorizer=process.env.COMM_PRODUCT_FINANCE_AUTHORIZER_DSN;
    const executor=process.env.COMM_PRODUCT_FINANCE_EXECUTOR_DSN;
    const rateId=input.operation==='stt'?process.env.COMM_CABINET_WHISPER_RATE_ID:process.env.COMM_CABINET_ELENA_RATE_ID;
    const guest=Object.freeze({...input.guest});
    if(!authorizer||!executor||authorizer===executor||!rateId||rateId.length>160||!uuid(guest.accountId)||
      guest.channel!=='telegram'||!guest.guestId||!guest.propertyId||!guest.reservationId||
      !/^[1-9][0-9]{0,15}$/.test(guest.authenticatedExternalRef)||!Number.isSafeInteger(Number(guest.authenticatedExternalRef))||
      !/^[a-f0-9]{64}$/.test(input.contentHash)||!input.reviewId||
      !initializePublicSttBudget(DEFAULT_PUBLIC_STT_BUDGET_DIR,false)||
      (input.operation==='stt'?!productCloudWhisperConfig():productSaluteConfig()?.voice!=='Elena')||
      await input.verifyContext()!==true)return undefined;
    const a=new URL(authorizer),e=new URL(executor);
    // Different credentials, but one pinned database/ledger. Never combine
    // a grant from one database with a claim against another.
    if(a.hostname!==e.hostname||(a.port||'5432')!==(e.port||'5432')||
       a.pathname!==e.pathname||a.username===e.username)return undefined;
    const acquireAuthorizer=acquireProductConnection(authorizer,'service_role');
    const acquireExecutor=acquireProductConnection(executor,'asi_comm_dispatch_executor');
    const sessionId=await resolveSession(acquireAuthorizer,guest);
    if(!sessionId||input.signal?.aborted)return undefined;
    const scope=Object.freeze({...guest,sessionId});
    return bindGuestProductVoiceFinance({acquireAuthorizer,acquireExecutor,
      quotaRoot:DEFAULT_PUBLIC_STT_BUDGET_DIR,signal:input.signal,transports: transports()},
      {sessionId,requestId:attemptId(scope,input.reviewId,input.operation,input.contentHash),rateId},
      {scope,verifyContext:input.verifyContext});
  }catch{return undefined;}
}
