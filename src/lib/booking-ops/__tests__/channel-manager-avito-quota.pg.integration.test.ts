import {readFileSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {Client} from 'pg';
import {describe,it,expect,vi} from 'vitest';
const {rpc,organization}=vi.hoisted(()=>({rpc:vi.fn(),organization:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/supabase',()=>({supabase:{rpc}}));
vi.mock('@/lib/auth',()=>({getSession:async()=>({userId:'fixture-user'})}));
vi.mock('@/lib/accounts',()=>({resolveAccountIdForUser:organization}));
import {createAvitoReadTransportForCurrentAccount} from '../channel-manager-avito-http-transport';
const socket=process.env.ASI_DISPOSABLE_PG_SOCKET;
const enabled=Boolean(socket);
describe('Avito durable account quota on disposable PostgreSQL',()=>{
 it('requires an isolated database when requested',()=>expect(process.env.ASI_REQUIRE_DISPOSABLE_PG!=='1'||enabled).toBe(true));
 it.skipIf(!enabled)('serializes competing workers, isolates accounts and refuses missing policy',async()=>{
  const cfg={host:socket,port:Number(process.env.ASI_DISPOSABLE_PG_PORT),database:'asi_avito_quota_test'};
  const admin=new Client(cfg),a=new Client(cfg),b=new Client(cfg);await admin.connect();await a.connect();await b.connect();
  try{
   expect((await admin.query('SELECT current_database() AS name')).rows[0].name).toBe('asi_avito_quota_test');
   expect((await admin.query("SELECT to_regclass('public.accounts') AS t")).rows[0].t).toBeNull();
   await admin.query(`CREATE TABLE public.accounts(id uuid PRIMARY KEY); CREATE TABLE public.dist_distribution_channels(id uuid PRIMARY KEY,code text,status text); CREATE TABLE public.dist_ota_accounts(id uuid PRIMARY KEY,account_id uuid REFERENCES public.accounts(id),channel_id uuid REFERENCES public.dist_distribution_channels(id),external_id text,status text); DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='asi_comm_dispatch_executor') THEN CREATE ROLE asi_comm_dispatch_executor NOLOGIN; END IF; END $$; GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT ON public.dist_ota_accounts,public.dist_distribution_channels TO service_role;`);
   const sql=readFileSync('supabase/migrations/20261209100000_comm_voice_guest_binding.sql','utf8').split('-- BEGIN AVITO ACCOUNT QUOTA\n')[1]?.split('-- END AVITO ACCOUNT QUOTA')[0];expect(sql).toBeTruthy();await admin.query(sql!);
   const account=randomUUID(),other=randomUUID(),missing=randomUUID();
   await admin.query('INSERT INTO public.accounts VALUES($1),($2),($3)',[account,other,missing]);
   await admin.query('INSERT INTO public.booking_cm_avito_account_quota_v1(account_id,max_calls,window_ms,enabled) VALUES($1,1,60000,true),($2,1,60000,true)',[account,other]);
   const take=(c:Client,id:string)=>c.query('SELECT public.booking_cm_take_avito_read_slot_v1($1) AS slot',[id]).then(r=>r.rows[0].slot);
   await a.query('SET ROLE service_role');await b.query('SET ROLE service_role');
   await a.query('BEGIN');expect(await take(a,account)).toEqual({allowed:true,retryAfterMs:0});
   const rival=take(b,account);await a.query('COMMIT');expect(await rival).toMatchObject({allowed:false});
   expect(await take(b,other)).toEqual({allowed:true,retryAfterMs:0});
   await expect(take(a,missing)).rejects.toThrow('avito_quota_policy_unavailable');
   await expect(a.query('UPDATE public.booking_cm_avito_account_quota_v1 SET max_calls=100 WHERE account_id=$1',[account])).rejects.toThrow('permission denied');
   await expect(a.query('UPDATE public.booking_cm_avito_account_quota_v1 SET used=0 WHERE account_id=$1',[account])).rejects.toThrow('permission denied');
   expect((await admin.query('SELECT used FROM public.booking_cm_avito_account_quota_v1 WHERE account_id=$1',[account])).rows[0].used).toBe(1);
   await admin.query("UPDATE public.booking_cm_avito_account_quota_v1 SET window_started_at=clock_timestamp()-interval '61 seconds' WHERE account_id=$1",[account]);
   expect(await take(a,account)).toEqual({allowed:true,retryAfterMs:0});
   await admin.query('UPDATE public.booking_cm_avito_account_quota_v1 SET used=0 WHERE account_id=$1',[account]);
   const channel=randomUUID(),ota=randomUUID(),credential=randomUUID(),token=['fixture','token'].join('-'),fingerprint=createHash('sha256').update(token).digest('hex');
   await admin.query("INSERT INTO public.dist_distribution_channels VALUES($1,'avito','active')",[channel]);
   await admin.query("INSERT INTO public.dist_ota_accounts VALUES($1,$2,$3,'42','active')",[ota,account,channel]);
   await admin.query("INSERT INTO public.booking_cm_avito_verified_binding_v1 VALUES($1,$2,$3,42,$4,ARRAY[101]::bigint[],clock_timestamp(),true)",[ota,account,credential,fingerprint]);
   organization.mockResolvedValue(account);
   rpc.mockImplementation(async(name:string,args:Record<string,unknown>)=>{
     try{
       if(name==='booking_cm_get_avito_verified_binding_v1')return {data:(await b.query('SELECT public.booking_cm_get_avito_verified_binding_v1($1,$2,$3) AS data',[args.p_organization_id,args.p_avito_account_id,args.p_credential_id])).rows[0].data,error:null};
       if(name==='booking_cm_take_avito_verified_slot_v1')return {data:(await b.query('SELECT public.booking_cm_take_avito_verified_slot_v1($1,$2,$3,$4,$5) AS data',[args.p_organization_id,args.p_avito_account_id,args.p_credential_id,args.p_token_sha256,args.p_item_id])).rows[0].data,error:null};
       throw Error('unexpected rpc');
     }catch(error){return {data:null,error};}
   });
   const fetchMock=vi.fn(async()=>new Response(JSON.stringify({bookings:[]}),{status:200}));
   vi.stubGlobal('fetch',fetchMock);vi.stubEnv('ASI_SYNTHETIC_NO_SEND','');
   await admin.query('ALTER ROLE service_role LOGIN');
   vi.stubEnv('ASI_CHANNEL_IMPORT_PG_URL','postgresql://service_role@localhost:'+process.env.ASI_DISPOSABLE_PG_PORT+'/asi_avito_quota_test?host='+encodeURIComponent(socket!));
   const identity=(await admin.query('SELECT public.booking_cm_avito_db_identity_read_v1() AS identity')).rows[0].identity;
   vi.stubEnv('ASI_AVITO_CANONICAL_PG_SYSTEM_IDENTIFIER',identity.systemIdentifier);vi.stubEnv('ASI_AVITO_CANONICAL_PG_DATABASE_OID',identity.databaseOid);vi.stubEnv('ASI_AVITO_CANONICAL_PG_INSTANCE_ID',identity.instanceId);
   await expect(a.query('UPDATE public.booking_cm_avito_db_identity_v1 SET instance_id=gen_random_uuid()')).rejects.toThrow('permission denied');

   vi.stubEnv('ASI_AVITO_READ_ONLY_PILOT_ENABLED','true');vi.stubEnv('ASI_AVITO_CREDENTIAL_'+credential.replace(/-/g,'').toUpperCase(),token);
   try{
     const one=await createAvitoReadTransportForCurrentAccount(ota,credential),two=await createAvitoReadTransportForCurrentAccount(ota,credential);
     // Observe the actual quota backend, then prove it is still executing the
     // dispatch transaction while HTTP is invoked (no PostgREST calls).
     await admin.query(`CREATE TABLE public.fixture_quota_backend(pid int); CREATE FUNCTION public.fixture_capture_quota_backend() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.used>OLD.used THEN INSERT INTO public.fixture_quota_backend VALUES(pg_backend_pid()); END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_capture_quota_backend AFTER UPDATE OF used ON public.booking_cm_avito_account_quota_v1 FOR EACH ROW EXECUTE FUNCTION public.fixture_capture_quota_backend()`);
     fetchMock.mockImplementationOnce(async()=>{
       const proof=await admin.query("SELECT a.pid,a.datname,a.state FROM public.fixture_quota_backend q JOIN pg_stat_activity a ON a.pid=q.pid WHERE a.application_name='asi-avito-read-authorization'");
       expect(proof.rows).toHaveLength(1);expect(proof.rows[0]).toMatchObject({datname:'asi_avito_quota_test',state:'idle in transaction'});
       return new Response(JSON.stringify({bookings:[]}),{status:200});
     });
     expect(await one.getBookings(101,'2026-12-01','2026-12-03')).toEqual({bookings:[]});
     await admin.query('DROP TRIGGER fixture_capture_quota_backend ON public.booking_cm_avito_account_quota_v1');
     console.log('AVITO_CANONICAL_DATABASE same_backend_quota_and_lock=PASS');
     expect(fetchMock).toHaveBeenCalledTimes(1);expect(rpc).not.toHaveBeenCalled();
     // A second writable database with the same cluster ID and copied instance
     // token is still not the canonical database. Never trust URL alone.
     const canonicalUrl=process.env.ASI_CHANNEL_IMPORT_PG_URL!;
     await admin.query('CREATE DATABASE asi_avito_quota_clone');
     const clone=new Client({...cfg,database:'asi_avito_quota_clone'});await clone.connect();
     try{
       await clone.query(`CREATE TABLE public.accounts(id uuid PRIMARY KEY); CREATE TABLE public.dist_distribution_channels(id uuid PRIMARY KEY,code text,status text); CREATE TABLE public.dist_ota_accounts(id uuid PRIMARY KEY,account_id uuid REFERENCES public.accounts(id),channel_id uuid REFERENCES public.dist_distribution_channels(id),external_id text,status text); GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT ON public.dist_ota_accounts,public.dist_distribution_channels TO service_role;`);
       await clone.query(sql!);await clone.query('UPDATE public.booking_cm_avito_db_identity_v1 SET instance_id=$1',[identity.instanceId]);
       await clone.query('INSERT INTO public.accounts VALUES($1)',[account]);await clone.query('INSERT INTO public.booking_cm_avito_account_quota_v1(account_id,max_calls,window_ms,enabled) VALUES($1,1,60000,true)',[account]);
       await clone.query("INSERT INTO public.dist_distribution_channels VALUES($1,'avito','active')",[channel]);await clone.query("INSERT INTO public.dist_ota_accounts VALUES($1,$2,$3,'42','active')",[ota,account,channel]);await clone.query("INSERT INTO public.booking_cm_avito_verified_binding_v1 VALUES($1,$2,$3,42,$4,ARRAY[101]::bigint[],clock_timestamp(),true)",[ota,account,credential,fingerprint]);
       const otherIdentity=(await clone.query('SELECT public.booking_cm_avito_db_identity_read_v1() AS identity')).rows[0].identity;expect(otherIdentity).toMatchObject({systemIdentifier:identity.systemIdentifier,instanceId:identity.instanceId});expect(otherIdentity.databaseOid).not.toBe(identity.databaseOid);
       vi.stubEnv('ASI_CHANNEL_IMPORT_PG_URL',canonicalUrl.replace('/asi_avito_quota_test?','/asi_avito_quota_clone?'));
       await expect(one.getItem(101)).rejects.toThrow('avito_canonical_database_identity_mismatch');
       await expect(createAvitoReadTransportForCurrentAccount(ota,credential)).rejects.toThrow('avito_canonical_database_identity_mismatch');
       expect((await clone.query('SELECT used FROM public.booking_cm_avito_account_quota_v1 WHERE account_id=$1',[account])).rows[0].used).toBe(0);expect(fetchMock).toHaveBeenCalledTimes(1);
       console.log('AVITO_CANONICAL_CLONE copied_instance_same_cluster_writable_clone=DENIED before_quota_http=PASS');
     }finally{vi.stubEnv('ASI_CHANNEL_IMPORT_PG_URL',canonicalUrl);await clone.end();await admin.query('DROP DATABASE asi_avito_quota_clone');}

     expect((await admin.query('SELECT used FROM public.booking_cm_avito_account_quota_v1 WHERE account_id=$1',[account])).rows[0].used).toBe(1);
     await expect(two.getItem(101)).rejects.toMatchObject({status:429});
     await expect(two.getItem(102)).rejects.toThrow('avito_item_scope_mismatch');
     organization.mockResolvedValue(other);await expect(two.getItem(101)).rejects.toThrow('avito_verified_binding_unavailable');await expect(createAvitoReadTransportForCurrentAccount(ota,credential)).rejects.toThrow('avito_verified_binding_unavailable');
     organization.mockResolvedValue(account);await expect(createAvitoReadTransportForCurrentAccount(ota,randomUUID())).rejects.toThrow('avito_verified_binding_unavailable');
     expect(fetchMock).toHaveBeenCalledTimes(1);
     await admin.query('UPDATE public.booking_cm_avito_account_quota_v1 SET used=0 WHERE account_id=$1',[account]);
     fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({resources:[{id:101,title:'own'},{id:102,title:'foreign'}],meta:{total:2}}),{status:200}));
     expect(await one.listItems()).toEqual({resources:[{id:101,title:'own'}]});
     expect(fetchMock).toHaveBeenCalledTimes(2);
     // Production missing credential fails at transport construction; no slot
     // or HTTP can be consumed. Fake credentials exist only in this test.
     vi.stubEnv('NODE_ENV','production');await expect(createAvitoReadTransportForCurrentAccount(ota,credential)).rejects.toThrow('avito_canonical_database_tls_unconfigured');
     vi.stubEnv('NODE_ENV','test');vi.stubEnv('ASI_AVITO_CREDENTIAL_'+credential.replace(/-/g,'').toUpperCase(),'');
     await expect(createAvitoReadTransportForCurrentAccount(ota,credential)).rejects.toThrow('avito_credentials_unavailable');expect(fetchMock).toHaveBeenCalledTimes(2);
     vi.stubEnv('ASI_AVITO_CREDENTIAL_'+credential.replace(/-/g,'').toUpperCase(),token);
     // The quota commit and dispatch lock use the same physical backend. A
     // fixture trigger records the quota backend and revokes before lock.
     await admin.query('UPDATE public.booking_cm_avito_account_quota_v1 SET used=0 WHERE account_id=$1',[account]);
     await admin.query('UPDATE public.booking_cm_avito_verified_binding_v1 SET allowed_item_ids=ARRAY[102]::bigint[] WHERE credential_id=$1',[credential]);
     fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({resources:[{id:101},{id:102}]}),{status:200}));
     expect(await one.listItems()).toEqual({resources:[{id:102}]});expect(fetchMock).toHaveBeenCalledTimes(3);
     await admin.query('UPDATE public.booking_cm_avito_account_quota_v1 SET used=0 WHERE account_id=$1',[account]);
     await admin.query(`CREATE FUNCTION public.fixture_revoke_after_quota() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.used>OLD.used THEN UPDATE public.booking_cm_avito_verified_binding_v1 SET enabled=false WHERE organization_id=NEW.account_id; END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_revoke_after_quota AFTER UPDATE OF used ON public.booking_cm_avito_account_quota_v1 FOR EACH ROW EXECUTE FUNCTION public.fixture_revoke_after_quota()`);
     await expect(one.getItem(102)).rejects.toThrow('avito_verified_binding_unavailable');expect(fetchMock).toHaveBeenCalledTimes(3);
     expect((await admin.query('SELECT used FROM public.booking_cm_avito_account_quota_v1 WHERE account_id=$1',[account])).rows[0].used).toBe(1);
     await admin.query('DROP TRIGGER fixture_revoke_after_quota ON public.booking_cm_avito_account_quota_v1');
     expect(rpc).not.toHaveBeenCalled();

     await admin.query('UPDATE public.booking_cm_avito_verified_binding_v1 SET enabled=false WHERE credential_id=$1',[credential]);
     await expect(two.getItem(101)).rejects.toThrow('avito_verified_binding_unavailable');
     vi.stubEnv('ASI_AVITO_READ_ONLY_PILOT_ENABLED','false');
     await expect(two.listItems()).rejects.toThrow('avito_read_admission_closed');
     expect(fetchMock).toHaveBeenCalledTimes(3);
   }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();rpc.mockReset();organization.mockReset();}
   console.log('ASI_AVITO_VERIFIED_BINDING cross_org=PASS credential_mismatch=PASS revocation=PASS');
   console.log('ASI_AVITO_REAL_TRANSPORT_QUOTA sql_before_http=PASS shared_slot=PASS blocked_no_http=PASS');
   console.log('ASI_AVITO_QUOTA_PG concurrent_slot=PASS account_isolation=PASS missing_policy=PASS policy_mutation_denied=PASS rollover=PASS');
  }finally{await a.query('ROLLBACK').catch(()=>undefined);await a.end();await b.end();await admin.end();}
 },30000);
});
