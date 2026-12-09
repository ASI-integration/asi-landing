import 'server-only';
import {createHash} from 'node:crypto';
import {Client} from 'pg';
import {checkServerIdentity} from 'node:tls';
import {resolveChannelImportPgUrl} from './channel-import-transaction-runtime';
import {guardExternalEffect} from '@/lib/safety/no-external-effects';
import {getSession} from '@/lib/auth';
import {resolveAccountIdForUser} from '@/lib/accounts';
import {AVITO_OFFICIAL_DOCS} from './channel-manager-avito-contract';

type Binding={organizationId:string;avitoAccountId:string;credentialId:string;providerUserId:number;tokenSha256:string;allowedItemIds:number[]};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
function positiveId(value:number){if(!Number.isSafeInteger(value)||value<1)throw Error('avito_invalid_identifier');return String(value);}
function validDate(value:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error('avito_invalid_date');const d=new Date(value+'T00:00:00.000Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)throw Error('avito_invalid_date');return value;}
async function currentOrganization(){const session=await getSession();if(!session.userId)throw Error('avito_auth_required');const id=await resolveAccountIdForUser(session.userId);if(!uuid(id))throw Error('avito_auth_required');return id;}
function validateBinding(data:any,organizationId:string,avitoAccountId:string,credentialId:string):Binding{
 if(!data||data.organizationId!==organizationId||data.avitoAccountId!==avitoAccountId||data.credentialId!==credentialId||!Number.isSafeInteger(data.providerUserId)||data.providerUserId<1||!Array.isArray(data.allowedItemIds)||!data.allowedItemIds.length||!data.allowedItemIds.every((id:unknown)=>typeof id==='number'&&Number.isSafeInteger(id)&&id>0)||typeof data.tokenSha256!=='string'||!/^[a-f0-9]{64}$/.test(data.tokenSha256))throw Error('avito_verified_binding_unavailable');
 return data as Binding;
}
type CanonicalIdentity={systemIdentifier:string;databaseOid:string;instanceId:string};
function expectedIdentity():CanonicalIdentity{
 const systemIdentifier=process.env.ASI_AVITO_CANONICAL_PG_SYSTEM_IDENTIFIER, databaseOid=process.env.ASI_AVITO_CANONICAL_PG_DATABASE_OID, instanceId=process.env.ASI_AVITO_CANONICAL_PG_INSTANCE_ID;
 if(!systemIdentifier||!/^\d{1,20}$/.test(systemIdentifier)||!databaseOid||!/^\d{1,10}$/.test(databaseOid)||!uuid(instanceId))throw Error('avito_canonical_database_identity_unconfigured');
 return {systemIdentifier,databaseOid,instanceId:instanceId.toLowerCase()};
}
function canonicalClient(){
 const expected=expectedIdentity();const connectionString=resolveChannelImportPgUrl();
 const production=process.env.NODE_ENV==='production'||process.env.VERCEL_ENV==='production'||process.env.ASI_DEPLOY_ENV==='production';
 const pin=process.env.ASI_AVITO_CANONICAL_PG_SERVER_SHA256;
 // A physical copy can inherit the system ID and all table data. Production
 // therefore also authenticates the independently pinned direct server TLS
 // identity. Never reuse that server private key on a restored clone.
 if(production&&(!pin||!/^[a-f0-9]{64}$/.test(pin)))throw Error('avito_canonical_database_tls_unconfigured');
 if(pin){
  const url=new URL(connectionString);
  if(!/^[a-f0-9]{64}$/.test(pin)||url.search||!url.hostname)throw Error('avito_canonical_database_tls_invalid');
  // No URL options may override pg's TLS options (including sslmode/host).
  const client=new Client({connectionString,connectionTimeoutMillis:5000,application_name:'asi-avito-read-authorization',ssl:{rejectUnauthorized:true,checkServerIdentity:(hostname,cert)=>checkServerIdentity(hostname,cert)||(cert.raw&&createHash('sha256').update(cert.raw).digest('hex')===pin?undefined:Error('avito_canonical_database_tls_mismatch'))}});
  return {client,expected};
 }
 return {client:new Client({connectionString,connectionTimeoutMillis:5000,application_name:'asi-avito-read-authorization'}),expected};
}
async function assertWritableCanonical(client:Client,expected:CanonicalIdentity){
 const {rows}=await client.query("SELECT current_user::text AS role,session_user::text AS login,pg_is_in_recovery() AS replica,current_setting('transaction_read_only') AS readonly,pg_backend_pid() AS pid,current_database() AS database,public.booking_cm_avito_db_identity_read_v1() AS identity");
 const who=rows[0];if(who?.role!=='service_role'||who?.login!=='service_role'||who.replica!==false||who.readonly!=='off')throw Error('avito_dispatch_role_denied');
 const actual=who.identity;
 if(!actual||actual.systemIdentifier!==expected.systemIdentifier||actual.databaseOid!==expected.databaseOid||actual.instanceId!==expected.instanceId)throw Error('avito_canonical_database_identity_mismatch');
 return {pid:who.pid,database:who.database};
}
async function getBinding(client:Client,organizationId:string,avitoAccountId:string,credentialId:string):Promise<Binding>{
 const {rows}=await client.query('SELECT public.booking_cm_get_avito_verified_binding_v1($1,$2,$3) AS binding',[organizationId,avitoAccountId,credentialId]);
 return validateBinding(rows[0]?.binding,organizationId,avitoAccountId,credentialId);
}
function resolveToken(b:Binding){
 // The owner provisions the credential in the server secret environment.
 // Request JSON never supplies a token or a variable name.
 const token=process.env['ASI_AVITO_CREDENTIAL_'+b.credentialId.replace(/-/g,'').toUpperCase()];
 if(!token||/[\r\n]/.test(token)||createHash('sha256').update(token).digest('hex')!==b.tokenSha256)throw Error('avito_credentials_unavailable');return token;
}
/** Only this server-side factory creates the real HTTP transport. IDs are
 * selectors, never assertions of organization/credential ownership. */
export async function createAvitoReadTransportForCurrentAccount(avitoAccountId:string,credentialId:string){
 if(!uuid(avitoAccountId)||!uuid(credentialId))throw Error('avito_invalid_binding');
 const organizationId=await currentOrganization();
 const {client,expected}=canonicalClient();
 try{await client.connect();await assertWritableCanonical(client,expected);resolveToken(await getBinding(client,organizationId,avitoAccountId,credentialId));}finally{await client.end();}
 return new AvitoReadHttpTransport(organizationId,avitoAccountId,credentialId);
}
class AvitoReadHttpTransport {
 constructor(private readonly organizationId:string,private readonly avitoAccountId:string,private readonly credentialId:string){}
 async listItems(page=1,perPage=50):Promise<unknown>{
  positiveId(page);positiveId(perPage);if(perPage>50||page>10000)throw Error('avito_invalid_page');
  const {response,binding}=await this.get(b=>'/core/v1/items',null,new URLSearchParams({page:String(page),per_page:String(perPage)}));
  if(!response||typeof response!=='object'||!Array.isArray((response as {resources?:unknown}).resources))throw Error('avito_listing_payload_invalid');
  const allowed=new Set(binding.allowedItemIds);
  return {resources:(response as {resources:unknown[]}).resources.filter((r):r is {id:number}=>Boolean(r&&typeof r==='object'&&'id' in r&&typeof r.id==='number'&&allowed.has(r.id)))};
 }
 async getItem(itemId:number):Promise<unknown>{positiveId(itemId);return (await this.get(b=>`/core/v1/accounts/${b.providerUserId}/items/${itemId}`,itemId)).response;}
 async getBookings(itemId:number,dateStart:string,dateEnd:string,withUnpaid=true):Promise<unknown>{
  positiveId(itemId);validDate(dateStart);validDate(dateEnd);if(dateStart>=dateEnd)throw Error('avito_invalid_date_range');
  return (await this.get(b=>`/realty/v1/accounts/${b.providerUserId}/items/${itemId}/bookings`,itemId,new URLSearchParams({date_start:dateStart,date_end:dateEnd,with_unpaid:String(withUnpaid)}))).response;
 }
 private async get(path:(b:Binding)=>string,itemId:number|null,query?:URLSearchParams){
  guardExternalEffect('avito.readHttpTransport');if(process.env.ASI_AVITO_READ_ONLY_PILOT_ENABLED!=='true')throw Error('avito_read_admission_closed');
  if(await currentOrganization()!==this.organizationId)throw Error('avito_verified_binding_unavailable');
  // One physical connection to the writable import database, for both the
  // durable quota transaction and the subsequent authorization lock.
  const {client,expected}=canonicalClient();
  const abort=new AbortController();const lost=()=>abort.abort();client.on('error',lost);client.on('end',lost);
  try{
   await client.connect();
   await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'");
   const quotaBackend=await assertWritableCanonical(client,expected);
   const binding=await getBinding(client,this.organizationId,this.avitoAccountId,this.credentialId);
   if(itemId!==null&&!binding.allowedItemIds.includes(itemId))throw Error('avito_item_scope_mismatch');
   const token=resolveToken(binding);
   const slot=(await client.query('SELECT public.booking_cm_take_avito_verified_slot_v1($1,$2,$3,$4,$5) AS slot',[this.organizationId,this.avitoAccountId,this.credentialId,binding.tokenSha256,itemId])).rows[0]?.slot;
   if(!slot||typeof slot.allowed!=='boolean'||!Number.isSafeInteger(slot.retryAfterMs)||slot.retryAfterMs<0||slot.retryAfterMs>86400000||slot.allowed!==(slot.retryAfterMs===0))throw Error('avito_verified_binding_unavailable');
   await client.query('COMMIT'); // quota must remain consumed even if HTTP fails
   if(!slot.allowed)throw Object.assign(Error('avito_rate_limit'),{status:429,retryAfterMs:slot.retryAfterMs});
   const granted=validateBinding(slot.binding,this.organizationId,this.avitoAccountId,this.credentialId);
   if(granted.tokenSha256!==binding.tokenSha256||(itemId!==null&&!granted.allowedItemIds.includes(itemId)))throw Error('avito_verified_binding_unavailable');
   if(resolveToken(granted)!==token)throw Error('avito_credentials_unavailable');
   await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'; SET LOCAL idle_in_transaction_session_timeout='20s'");
   const dispatchBackend=await assertWritableCanonical(client,expected);
   if(dispatchBackend.pid!==quotaBackend.pid||dispatchBackend.database!==quotaBackend.database)throw Error('avito_dispatch_database_changed');
   const locked=validateBinding((await client.query('SELECT public.booking_cm_lock_avito_dispatch_binding_v1($1,$2,$3,$4,$5) AS binding',[this.organizationId,this.avitoAccountId,this.credentialId,granted.tokenSha256,itemId])).rows[0]?.binding,this.organizationId,this.avitoAccountId,this.credentialId);
   if(locked.providerUserId!==granted.providerUserId||locked.tokenSha256!==granted.tokenSha256||JSON.stringify([...locked.allowedItemIds].sort())!==JSON.stringify([...granted.allowedItemIds].sort())||resolveToken(locked)!==token)throw Error('avito_verified_binding_unavailable');
   if(abort.signal.aborted)throw Error('avito_dispatch_connection_lost');
   const url=new URL(path(locked),AVITO_OFFICIAL_DOCS.apiBase);if(query)url.search=query.toString();
   const response=await fetch(url,{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',redirect:'error',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(10000)])});
   if(!response.ok)throw Object.assign(Error('avito_read_failed'),{status:response.status});
   const body=await response.json() as unknown;if(abort.signal.aborted)throw Error('avito_dispatch_connection_lost');
   await client.query('COMMIT');return {response:body,binding:locked};
  }catch(error){try{await client.query('ROLLBACK');}catch{}throw error;}
  finally{await client.end();client.off('error',lost);client.off('end',lost);}
 }
}
