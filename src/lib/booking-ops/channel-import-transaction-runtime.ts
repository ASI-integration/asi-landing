import { Pool } from 'pg';
import { withBookingImportTransaction } from './channel-import-transaction';
import type { PoolClient } from 'pg';

export function resolveChannelImportPgUrl(env:Record<string,string|undefined>=process.env):string {
 const nonProd=env.VERCEL_ENV!=='production'&&env.ASI_DEPLOY_ENV!=='production'&&(env.NODE_ENV==='development'||env.ASI_DEPLOY_ENV==='staging');
 const value=env.ASI_CHANNEL_IMPORT_PG_URL?.trim()||(nonProd?env.DATABASE_URL?.trim():undefined);
 if(!value)throw Error('channel_import_database_unavailable');
 let url:URL;try{url=new URL(value);}catch{throw Error('channel_import_database_invalid');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username||!url.pathname||url.pathname==='/')throw Error('channel_import_database_invalid');
 return value;
}

/** No REST fallback for a snapshot once admitted to the transaction path. */
export async function runSutochnoImportTransaction<T>(work:(tx:PoolClient)=>Promise<T>):Promise<T>{
 const connectionString=resolveChannelImportPgUrl();
 const pool=new Pool({connectionString,max:1,connectionTimeoutMillis:5000,application_name:'asi-channel-import'});
 let client:PoolClient|undefined;
 try{
  client=await pool.connect();
  const identity=await client.query('SELECT current_user::text AS role,session_user::text AS login');
  if(identity.rows[0]?.role!=='service_role'||identity.rows[0]?.login!=='service_role')throw Error('channel_import_database_role_denied');
  return await withBookingImportTransaction(client,work);
 }finally{if(client)client.release(true);await pool.end();}
}
