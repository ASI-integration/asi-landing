import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { describe, it, expect } from 'vitest';
import {normalizeCm02Export,cm02ManualRows,CM02_FORMAT} from '../channel-manager-provider-import';

const socket = process.env.ASI_DISPOSABLE_PG_SOCKET;
const url = process.env.ASI_DISPOSABLE_POSTGRES_URL;
const enabled = Boolean(socket || (url && !/prod|staging/i.test(url)));
const required = process.env.ASI_REQUIRE_DISPOSABLE_PG === '1';

describe('Atomic OTA calendar replacement on disposable PostgreSQL', () => {
  it('requires an isolated database when real PostgreSQL is mandatory', () => {
    expect(!required || enabled).toBe(true);
  });
  it.skipIf(!enabled)('rolls back both date updates and inserts when a later delete fails; preserves foreign scope', async () => {
    const client = new Client(socket ? { host: socket, port: Number(process.env.ASI_DISPOSABLE_PG_PORT), database: 'asi_calendar_test' } : { connectionString: url });
    await client.connect();
    try {
      const db = await client.query('SELECT current_database() AS name');
      expect(db.rows[0].name).toMatch(/^asi_(?:calendar|recovery)_test$/);
      await client.query('BEGIN');
      // Temporary fixture schema uses a fresh database. Refuse existing product
      // tables instead of dropping or replacing any data. All DDL is rolled back.
      const existing = await client.query("SELECT to_regclass('public.booking_channel_calendar_snapshots') AS existing");
      expect(existing.rows[0].existing).toBeNull();
      await client.query(`
        CREATE TABLE public.properties(id uuid PRIMARY KEY,account_id uuid NOT NULL);
        CREATE TABLE public.booking_ops_records(id uuid PRIMARY KEY,account_id text NOT NULL,property_id text NOT NULL,guest_name text,normalized_status text,updated_at timestamptz DEFAULT now(),availability_status text,overbooking_risk_status text,availability_summary jsonb);
        CREATE TABLE public.booking_overbooking_conflict_checks(id uuid PRIMARY KEY,account_id text,property_setup_id uuid,property_id text,booking_id uuid REFERENCES public.booking_ops_records(id),check_type text,status text,requested_date_from date,requested_date_to date,conflicts jsonb,warnings jsonb,blockers jsonb,safe_summary text);
        CREATE TABLE public.booking_availability_holds(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),booking_id uuid,account_id text,property_id text,status text,updated_at timestamptz);
        CREATE TABLE public.booking_property_setup_profiles(id uuid PRIMARY KEY,owner_setup_id uuid,property_id text);
        CREATE TABLE public.booking_channel_manager_connections(id uuid PRIMARY KEY,owner_setup_id uuid,property_setup_id uuid,provider text,source_id text,metadata jsonb,updated_at timestamptz DEFAULT now());
        CREATE TABLE public.booking_channel_imported_objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),connection_id uuid,provider text,external_object_id text,matched_property_setup_id uuid,matched_property_id text,import_run_id uuid,match_status text DEFAULT 'unmatched',updated_at timestamptz DEFAULT now(),UNIQUE(connection_id,external_object_id));
        CREATE TABLE public.booking_channel_imported_bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),connection_id uuid REFERENCES public.booking_channel_manager_connections(id),provider text NOT NULL,external_booking_id text NOT NULL,external_object_id text,guest_safe_name text,guest_contact_ref text,checkin_date date,checkout_date date,guest_count integer,status text NOT NULL DEFAULT 'unknown',match_status text DEFAULT 'unmatched',import_run_id uuid,matched_property_setup_id uuid,matched_booking_id uuid,raw_snapshot jsonb DEFAULT '{}',updated_at timestamptz DEFAULT now(),UNIQUE(connection_id,external_booking_id));
        CREATE TABLE public.booking_channel_import_runs(id uuid PRIMARY KEY,connection_id uuid,provider text,status text,import_type text,metadata jsonb DEFAULT '{}');
        CREATE TABLE public.booking_ops_alert_run_locks(lock_scope text PRIMARY KEY,owner_id uuid,expires_at timestamptz,acquired_at timestamptz DEFAULT now());
        CREATE TABLE public.booking_channel_calendar_snapshots(
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),connection_id uuid NOT NULL REFERENCES public.booking_channel_manager_connections(id),
          import_run_id uuid REFERENCES public.booking_channel_import_runs(id),provider text NOT NULL,external_object_id text NOT NULL,date date NOT NULL,
          availability_status text NOT NULL DEFAULT 'unknown' CHECK(availability_status IN('available','blocked','booked','unknown')),
          min_stay integer,price_amount numeric(14,2),currency text,raw_snapshot jsonb NOT NULL DEFAULT '{}',
          created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
          UNIQUE(connection_id,external_object_id,date));
        DO $$ BEGIN
          IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
          IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
          IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
          IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='asi_comm_dispatch_executor') THEN CREATE ROLE asi_comm_dispatch_executor NOLOGIN; END IF;
        END $$;
        GRANT USAGE ON SCHEMA public TO service_role;
        GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
      `);
      const migration = readFileSync('supabase/migrations/20261209100000_comm_voice_guest_binding.sql','utf8');
      const sql = migration.split('-- BEGIN ATOMIC OTA CALENDAR RPC\n')[1]?.split('-- END ATOMIC OTA CALENDAR RPC')[0];
      expect(sql).toBeTruthy();
      await client.query(sql!);
      const fenceSql=migration.split('-- BEGIN CHANNEL IMPORT RECORD FENCE\n')[1]?.split('-- END CHANNEL IMPORT RECORD FENCE')[0];
      expect(fenceSql).toBeTruthy();await client.query(fenceSql!);
      const eventSql=migration.split('-- BEGIN OTA RECEIVED EVENT LEDGER\n')[1]?.split('-- END OTA RECEIVED EVENT LEDGER')[0];expect(eventSql).toBeTruthy();await client.query(eventSql!);
      const stageSql=migration.split('-- BEGIN ATOMIC SUTOCHNO IMPORT STAGE\n')[1]?.split('-- END ATOMIC SUTOCHNO IMPORT STAGE')[0];expect(stageSql).toBeTruthy();await client.query(stageSql!);
      const casSql=migration.split('-- BEGIN OFFLINE REVISION FENCE CAS\n')[1]?.split('-- END OFFLINE REVISION FENCE CAS')[0];expect(casSql).toBeTruthy();await client.query(casSql!);
      const rowFenceSql=migration.split('-- BEGIN LIVE IMPORT ROW FENCE\n')[1]?.split('-- END LIVE IMPORT ROW FENCE')[0];expect(rowFenceSql).toBeTruthy();
      const auditSql=migration.split('-- BEGIN FENCED AVAILABILITY AUDIT\n')[1]?.split('-- END FENCED AVAILABILITY AUDIT')[0];expect(auditSql).toBeTruthy();await client.query(auditSql!);
      const connectionId=randomUUID(), ownerSetupId=randomUUID(), propertySetupId=randomUUID(),propertyId=randomUUID(),accountId=randomUUID(),runId=randomUUID();
      const scope={connectionId,ownerSetupId,propertySetupId,propertyId,accountId};
      const fence={scope:'a'.repeat(64),digest:'b'.repeat(64),revision:2,kind:'incremental'};
      const metadata={accountId,cm02SourceId:'avito',cm02ExternalObjectId:'listing',cm02OfflineWriteFence:fence,liveSyncLease:{runId,status:'held'}};
      const foreign=randomUUID();
      await client.query('INSERT INTO public.properties VALUES($1,$2)',[propertyId,accountId]);
      await client.query('INSERT INTO public.booking_property_setup_profiles VALUES($1,$2,$3)',[propertySetupId,ownerSetupId,propertyId]);
      await client.query("INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,metadata) VALUES($1,$2,$3,'other','avito',$4),($5,$2,$3,'other','avito',$4)",[connectionId,ownerSetupId,propertySetupId,metadata,foreign]);
      await client.query("INSERT INTO public.booking_channel_imported_objects(connection_id,provider,external_object_id,matched_property_setup_id,matched_property_id) VALUES($1,'other','avito:listing',$2,$3)",[connectionId,propertySetupId,propertyId]);
      await client.query("INSERT INTO public.booking_channel_import_runs(id,connection_id,provider,status,import_type) VALUES($1,$2,'other','running','incremental_sync')",[runId,connectionId]);
      const lock='channel-import:'+createHash('sha256').update(JSON.stringify([accountId,propertyId])).digest('hex');
      await client.query("INSERT INTO public.booking_ops_alert_run_locks(lock_scope,owner_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '10 minutes')",[lock,runId]);
      await client.query(`INSERT INTO public.booking_channel_calendar_snapshots(connection_id,import_run_id,provider,external_object_id,date,availability_status,price_amount)
       VALUES($1,$2,'other','avito:listing','2026-07-10','blocked',100),
       ($1,$2,'other','avito:listing','2026-07-11','booked',200),
       ($1,$2,'other','avito:listing','2026-07-14','booked',300),
       ($1,$2,'other','avito:foreign','2026-07-11','booked',400),
       ($3,NULL,'other','avito:listing','2026-07-11','booked',500)`,[connectionId,runId,foreign]);
      await client.query(rowFenceSql!);
      const setLease=async(conn:string,owner:string,kind='live')=>client.query("SELECT set_config('app.lease_token',$2,true),set_config('app.lease_owner',$2,true),set_config('app.lease_connection',$1,true),set_config('app.lease_kind',$3,true)",[conn,owner,kind]);
      const clearLease=()=>setLease('','','');
      await setLease(connectionId,runId);

      await client.query('SET LOCAL ROLE service_role');
      await client.query("INSERT INTO public.booking_channel_imported_bookings(connection_id,provider,external_booking_id,external_object_id,checkin_date,checkout_date,status) VALUES($1,'other','unversioned','avito:listing','2026-08-10','2026-08-12','confirmed')",[connectionId]);
      await client.query("UPDATE public.booking_channel_imported_bookings SET checkout_date='2026-08-13' WHERE connection_id=$1 AND external_booking_id='unversioned'",[connectionId]);
      await client.query("UPDATE public.booking_channel_imported_bookings SET checkout_date='2026-08-13' WHERE connection_id=$1 AND external_booking_id='unversioned'",[connectionId]);
      await client.query('SAVEPOINT stale_unversioned');
      await expect(client.query("UPDATE public.booking_channel_imported_bookings SET checkout_date='2026-08-12' WHERE connection_id=$1 AND external_booking_id='unversioned'",[connectionId])).rejects.toThrow('channel_import_event_unversioned_replay');
      await client.query('ROLLBACK TO SAVEPOINT stale_unversioned');
      expect((await client.query("SELECT checkout_date::text AS checkout FROM public.booking_channel_imported_bookings WHERE external_booking_id='unversioned'")).rows[0].checkout).toBe('2026-08-13');
      expect((await client.query("SELECT count(*)::int AS n FROM public.booking_cm_received_events_v1 WHERE external_booking_id='unversioned'")).rows[0].n).toBe(2);
      await client.query("INSERT INTO public.booking_channel_imported_bookings(connection_id,provider,external_booking_id,external_object_id,checkin_date,checkout_date,status,external_revision) VALUES($1,'other','versioned','avito:listing','2026-07-15','2026-07-17','confirmed',1)",[connectionId]);
      await client.query("UPDATE public.booking_channel_imported_bookings SET checkout_date='2026-07-18',external_revision=2 WHERE external_booking_id='versioned'");
      await client.query('SAVEPOINT stale_versioned');
      await expect(client.query("UPDATE public.booking_channel_imported_bookings SET checkout_date='2026-07-17',external_revision=1 WHERE external_booking_id='versioned'")).rejects.toThrow('channel_import_event_stale_revision');
      await client.query('ROLLBACK TO SAVEPOINT stale_versioned');
      await client.query("UPDATE public.booking_channel_imported_bookings SET checkout_date='2026-07-17',external_revision=3 WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT external_revision::int AS rev FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0].rev).toBe(3);
      await client.query('RESET ROLE');
      await client.query('SET LOCAL ROLE service_role');
      await client.query("UPDATE public.booking_channel_imported_bookings SET guest_safe_name='Corrected',guest_contact_ref='ref-2',contact_revision=4 WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT external_revision::int AS booking_rev,contact_revision::int AS contact_rev,guest_safe_name FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0]).toEqual({booking_rev:3,contact_rev:4,guest_safe_name:'Corrected'});
      const beforeWatermark=(await client.query("SELECT updated_at FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0].updated_at;
      await client.query('SELECT pg_sleep(0.01)');
      await client.query("UPDATE public.booking_channel_imported_bookings SET contact_revision=7 WHERE external_booking_id='versioned'");
      const watermark=(await client.query("SELECT contact_revision::int AS rev,updated_at FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0];
      expect(watermark.rev).toBe(7);expect(watermark.updated_at.getTime()).toBeGreaterThan(beforeWatermark.getTime());
      await client.query('SAVEPOINT intermediate_contact');
      await expect(client.query("UPDATE public.booking_channel_imported_bookings SET guest_safe_name='Intermediate',contact_revision=6 WHERE external_booking_id='versioned'")).rejects.toThrow('channel_import_contact_stale_revision');
      await client.query('ROLLBACK TO SAVEPOINT intermediate_contact');
      expect((await client.query("SELECT guest_safe_name,contact_revision::int AS rev FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0]).toEqual({guest_safe_name:'Corrected',rev:7});
      await client.query("UPDATE public.booking_channel_imported_bookings SET external_revision=4,guest_safe_name='Stale same version',contact_revision=7 WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT external_revision::int AS b,contact_revision::int AS c,guest_safe_name FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0]).toEqual({b:4,c:7,guest_safe_name:'Corrected'});
      await client.query("UPDATE public.booking_channel_imported_bookings SET external_revision=2,checkout_date='2026-07-16',guest_safe_name='Fresh contact',contact_revision=8 WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT external_revision::int AS b,contact_revision::int AS c,guest_safe_name,checkout_date::text AS checkout FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0]).toEqual({b:4,c:8,guest_safe_name:'Fresh contact',checkout:'2026-07-17'});
      await client.query("UPDATE public.booking_channel_imported_bookings SET external_revision=5,checkout_date='2026-07-18',contact_revision=NULL WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT external_revision::int AS b,contact_revision::int AS c,guest_safe_name FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0]).toEqual({b:5,c:8,guest_safe_name:'Fresh contact'});
      console.log('ASI_OTA_INDEPENDENT_REVISION booking_only=PASS contact_only=PASS stale_contact_not_promoted=PASS');
      await client.query('SAVEPOINT stale_contact');
      await expect(client.query("UPDATE public.booking_channel_imported_bookings SET guest_safe_name='Old',contact_revision=1 WHERE external_booking_id='versioned'")).rejects.toThrow('channel_import_contact_stale_revision');
      await client.query('ROLLBACK TO SAVEPOINT stale_contact');
      await client.query("UPDATE public.booking_channel_imported_bookings SET status='cancelled',external_revision=6 WHERE external_booking_id='versioned'");
      await client.query('SAVEPOINT stale_terminal');
      await expect(client.query("UPDATE public.booking_channel_imported_bookings SET status='confirmed',external_revision=7 WHERE external_booking_id='versioned'")).rejects.toThrow('channel_import_terminal_transition');
      await client.query('ROLLBACK TO SAVEPOINT stale_terminal');
      await client.query("UPDATE public.booking_channel_imported_bookings SET status='confirmed',external_revision=7,raw_snapshot=jsonb_build_object('source_status','restored') WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT status FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0].status).toBe('confirmed');
      await client.query("UPDATE public.booking_channel_imported_bookings SET guest_safe_name='First' WHERE external_booking_id='unversioned'");
      await client.query("UPDATE public.booking_channel_imported_bookings SET guest_safe_name='Second' WHERE external_booking_id='unversioned'");
      await client.query('SAVEPOINT old_unversioned_contact');
      await expect(client.query("UPDATE public.booking_channel_imported_bookings SET guest_safe_name='First' WHERE external_booking_id='unversioned'")).rejects.toThrow('channel_import_contact_unversioned_replay');
      await client.query('ROLLBACK TO SAVEPOINT old_unversioned_contact');await client.query('RESET ROLE');
      await client.query('SET LOCAL ROLE service_role');
      await client.query("UPDATE public.booking_channel_imported_bookings SET status='cancelled',external_revision=8 WHERE external_booking_id='versioned'");
      await client.query("UPDATE public.booking_channel_imported_bookings SET status='confirmed',external_revision=9,contact_revision=3,guest_safe_name='Stale contact',raw_snapshot=jsonb_build_object('source_status','restored','guest_safe_name','Stale contact','contact_revision',3) WHERE external_booking_id='versioned'");
      expect((await client.query("SELECT status,external_revision::int AS b,contact_revision::int AS c,guest_safe_name,raw_snapshot FROM public.booking_channel_imported_bookings WHERE external_booking_id='versioned'")).rows[0]).toMatchObject({status:'confirmed',b:9,c:8,guest_safe_name:'Fresh contact',raw_snapshot:{source_status:'restored',guest_safe_name:'Fresh contact',contact_revision:8}});
      await client.query('RESET ROLE');console.log('ASI_MIXED_RESTORE fresh_booking_stale_contact=PASS');
      console.log('ASI_OTA_CONTACT_REVISION independent_revision=PASS terminal_guard=PASS unversioned_contact_replay=PASS');
      console.log('ASI_OTA_EVENT_RECEIPT known_unversioned_replay=PASS stale_revision=PASS higher_revision=PASS');
      const recordId=randomUUID();
      const write=(values:Record<string,unknown>,create=false)=>client.query('SELECT public.booking_cm_write_record_fenced_v1($1,$2,$3,$4,$5) AS row',[scope,runId,recordId,values,create]);
      const record=()=>client.query('SELECT guest_name FROM public.booking_ops_records WHERE id=$1',[recordId]);
      await client.query('SET LOCAL ROLE service_role');
      expect((await write({id:recordId,account_id:accountId,property_id:propertyId,guest_name:'original'},true)).rows[0].row.guest_name).toBe('original');
      await client.query('RESET ROLE');
      await client.query('SAVEPOINT stale_record');
      await client.query("UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE lock_scope=$1",[lock]);
      await client.query('SET LOCAL ROLE service_role');
      expect((await client.query('SELECT public.booking_cm_renew_live_lease_v1($1,$2) AS ok',[lock,runId])).rows[0].ok).toBe(false);
      await expect(write({guest_name:'expired'})).rejects.toThrow('channel_import_lease_lost');
      await client.query('ROLLBACK TO SAVEPOINT stale_record');
      expect((await record()).rows[0].guest_name).toBe('original');
      await client.query('SAVEPOINT successor_record');
      await client.query('UPDATE public.booking_ops_alert_run_locks SET owner_id=$1 WHERE lock_scope=$2',[randomUUID(),lock]);
      await client.query('SET LOCAL ROLE service_role');
      await expect(write({guest_name:'successor'})).rejects.toThrow('channel_import_lease_lost');
      await client.query('ROLLBACK TO SAVEPOINT successor_record');
      expect((await record()).rows[0].guest_name).toBe('original');
      await client.query('SAVEPOINT expired_during_record');
      await client.query(`CREATE FUNCTION public.delay_booking_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.2); RETURN NEW; END $$; CREATE TRIGGER delay_booking_record BEFORE UPDATE ON public.booking_ops_records FOR EACH ROW EXECUTE FUNCTION public.delay_booking_record();`);
      await client.query("UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()+interval '100 milliseconds' WHERE lock_scope=$1",[lock]);
      await client.query('SET LOCAL ROLE service_role');
      await expect(write({guest_name:'expired_during_write'})).rejects.toThrow('channel_import_lease_lost');
      await client.query('ROLLBACK TO SAVEPOINT expired_during_record');
      expect((await record()).rows[0].guest_name).toBe('original');
      await client.query('SET LOCAL ROLE service_role');
      expect((await write({guest_name:'valid'})).rows[0].row.guest_name).toBe('valid');
      await client.query('RESET ROLE');
      await client.query('SAVEPOINT physical_checkin');
      await client.query("UPDATE public.booking_ops_records SET normalized_status='checked_in' WHERE id=$1",[recordId]);
      await client.query('SET LOCAL ROLE service_role');
      await expect(write({normalized_status:'cancelled'})).rejects.toThrow('physical_lifecycle_operator_review_required');
      await client.query('ROLLBACK TO SAVEPOINT physical_checkin');
      console.log('ASI_PHYSICAL_CHECKIN_CANCEL_GUARD=PASS');
      console.log('ASI_BOOKING_RECORD_FENCE expired=PASS successor=PASS expired_during_write=PASS valid=PASS');
      const checkId=randomUUID();
      const auditValues={id:checkId,account_id:accountId,property_setup_id:propertySetupId,property_id:propertyId,booking_id:recordId,check_type:'channel_import',status:'no_conflict',requested_date_from:'2026-07-10',requested_date_to:'2026-07-12',conflicts:[],warnings:[],blockers:[],safe_summary:'fixture'};
      const audit=()=>client.query('SELECT public.booking_cm_persist_availability_check_fenced_v1($1,$2,$3) AS id',[scope,runId,auditValues]);
      await client.query('SAVEPOINT expired_audit');await client.query("UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE lock_scope=$1",[lock]);
      await client.query('SET LOCAL ROLE service_role');await expect(audit()).rejects.toThrow('channel_import_lease_lost');await client.query('ROLLBACK TO SAVEPOINT expired_audit');
      expect((await client.query('SELECT count(*)::int AS n FROM public.booking_overbooking_conflict_checks')).rows[0].n).toBe(0);
      await client.query('SAVEPOINT failed_risk_update');
      await client.query(`CREATE FUNCTION public.fixture_fail_risk() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.booking_overbooking_conflict_checks WHERE booking_id=NEW.id) THEN RAISE EXCEPTION 'fixture_audit_not_inserted'; END IF; RAISE EXCEPTION 'fixture_risk_failure'; END $$; CREATE TRIGGER fixture_fail_risk BEFORE UPDATE ON public.booking_ops_records FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_risk();`);
      await client.query('SET LOCAL ROLE service_role');await expect(audit()).rejects.toThrow('fixture_risk_failure');await client.query('ROLLBACK TO SAVEPOINT failed_risk_update');
      expect((await client.query('SELECT count(*)::int AS n FROM public.booking_overbooking_conflict_checks')).rows[0].n).toBe(0);
      await client.query('SET LOCAL ROLE service_role');expect((await audit()).rows[0].id).toBe(checkId);await client.query('RESET ROLE');
      expect((await client.query('SELECT availability_status,overbooking_risk_status FROM public.booking_ops_records WHERE id=$1',[recordId])).rows[0]).toEqual({availability_status:'held',overbooking_risk_status:'no_conflict'});
      console.log('ASI_FENCED_AVAILABILITY_AUDIT expired=PASS audit_and_risk_rollback=PASS valid=PASS');

      for(const table of ['booking_channel_imported_objects','booking_channel_imported_bookings','booking_channel_calendar_snapshots']){
        const update=`UPDATE public.${table} SET import_run_id=$2 WHERE connection_id=$1`;
        const del=`DELETE FROM public.${table} WHERE connection_id=$1`;
        const count=async()=>Number((await client.query(`SELECT count(*) FROM public.${table} WHERE connection_id=$1`,[connectionId])).rows[0].count);
        const original=await count();expect(original).toBeGreaterThan(0);
        for(const [sql,params] of [[update,[connectionId,runId]],[del,[connectionId]]] as const){
          await client.query('SAVEPOINT missing_lease');await clearLease();await client.query('SET LOCAL ROLE service_role');
          await expect(client.query(sql,[...params])).rejects.toThrow('channel_import_lease_required');await client.query('ROLLBACK TO SAVEPOINT missing_lease');
          await client.query('SAVEPOINT missing_owner');await client.query("SELECT set_config('app.lease_owner','',true)");await client.query('SET LOCAL ROLE service_role');
          await expect(client.query(sql,[...params])).rejects.toThrow('channel_import_lease_required');await client.query('ROLLBACK TO SAVEPOINT missing_owner');
          await client.query('SAVEPOINT row_lease_expired');
          await client.query("UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE lock_scope=$1",[lock]);
          await client.query('SET LOCAL ROLE service_role');await expect(client.query(sql,[...params])).rejects.toThrow('channel_import_lease_lost');await client.query('ROLLBACK TO SAVEPOINT row_lease_expired');
          await client.query('SAVEPOINT successor_lease');await client.query('UPDATE public.booking_ops_alert_run_locks SET owner_id=$2 WHERE lock_scope=$1',[lock,randomUUID()]);await client.query('SET LOCAL ROLE service_role');
          await expect(client.query(sql,[...params])).rejects.toThrow('channel_import_lease_lost');await client.query('ROLLBACK TO SAVEPOINT successor_lease');
          await client.query('SAVEPOINT valid_lease');await client.query('SET LOCAL ROLE service_role');expect((await client.query(sql,[...params])).rowCount).toBeGreaterThan(0);await client.query('ROLLBACK TO SAVEPOINT valid_lease');
          expect(await count()).toBe(original);
        }
      }
      console.log('ASI_LIVE_IMPORT_ROW_FENCE objects=PASS bookings=PASS calendar=PASS');

      const read=async()=> (await client.query('SELECT *,date::text AS date FROM public.booking_channel_calendar_snapshots ORDER BY id')).rows;
      const before=await read();
      const desired=[{date:'2026-07-10',availability_status:'available',price_amount:999,raw_snapshot:{}},{date:'2026-07-12',availability_status:'blocked',price_amount:888,raw_snapshot:{}}];
      const args=[connectionId,scope,runId,fence,'avito:listing','2026-07-10','2026-07-12',JSON.stringify(desired)];
      const call=()=>client.query('SELECT public.booking_cm_replace_calendar_atomic_v1($1,$2,$3,$4,$5,$6,$7,$8) AS ok',args);
      // The trigger fires only at deletion, after the RPC's INSERT/UPDATE.
      // Verify the preceding writes were visible before deliberately failing.
      await client.query(`CREATE FUNCTION public.fixture_fail_calendar_delete() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
        IF NOT EXISTS(SELECT 1 FROM public.booking_channel_calendar_snapshots WHERE connection_id=OLD.connection_id AND external_object_id=OLD.external_object_id AND date='2026-07-10' AND price_amount=999)
         OR NOT EXISTS(SELECT 1 FROM public.booking_channel_calendar_snapshots WHERE connection_id=OLD.connection_id AND external_object_id=OLD.external_object_id AND date='2026-07-12' AND price_amount=888) THEN
          RAISE EXCEPTION 'fixture_preceding_writes_missing';
        END IF;
        RAISE EXCEPTION 'fixture_injected_delete_failure';
       END $$;
       CREATE TRIGGER fixture_fail_delete BEFORE DELETE ON public.booking_channel_calendar_snapshots FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_calendar_delete();`);
      await client.query('SAVEPOINT before_failure');
      await client.query('SET LOCAL ROLE service_role');
      await expect(call()).rejects.toThrow('fixture_injected_delete_failure');
      await client.query('ROLLBACK TO SAVEPOINT before_failure');
      expect(await read()).toEqual(before);
      await client.query('DROP TRIGGER fixture_fail_delete ON public.booking_channel_calendar_snapshots');
      await client.query('SAVEPOINT before_bad_scope');
      await client.query('SET LOCAL ROLE service_role');
      await expect(client.query('SELECT public.booking_cm_replace_calendar_atomic_v1($1,$2,$3,$4,$5,$6,$7,$8)',[...args.slice(0,1),{...scope,accountId:randomUUID()},...args.slice(2)])).rejects.toThrow('scope_mismatch');
      await client.query('ROLLBACK TO SAVEPOINT before_bad_scope');
      expect(await read()).toEqual(before);
      await client.query('SAVEPOINT before_expired');
      await client.query("UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE lock_scope=$1",[lock]);
      await client.query('SET LOCAL ROLE service_role');
      await expect(call()).rejects.toThrow('offline_snapshot_calendar_lease_lost');
      await client.query('ROLLBACK TO SAVEPOINT before_expired');
      expect(await read()).toEqual(before);
      await client.query('SAVEPOINT before_successor');
      await client.query('UPDATE public.booking_ops_alert_run_locks SET owner_id=$1 WHERE lock_scope=$2',[randomUUID(),lock]);
      await client.query('SET LOCAL ROLE service_role');
      await expect(call()).rejects.toThrow('offline_snapshot_calendar_lease_lost');
      await client.query('ROLLBACK TO SAVEPOINT before_successor');
      expect(await read()).toEqual(before);
      await client.query('SET LOCAL ROLE service_role');
      expect((await call()).rows[0].ok).toBe(true);
      await client.query('RESET ROLE');
      const after=await read();
      expect(after).toEqual(expect.arrayContaining([
        expect.objectContaining({id:before.find(x=>x.connection_id===connectionId&&x.external_object_id==='avito:listing'&&x.date==='2026-07-10')!.id,price_amount:'999.00'}),
        expect.objectContaining({connection_id:connectionId,date:'2026-07-12',price_amount:'888.00'}),
        ...before.filter(x=>x.connection_id===foreign||x.external_object_id==='avito:foreign'||x.date==='2026-07-14'),
      ]));
      expect(after.some(x=>x.connection_id===connectionId&&x.external_object_id==='avito:listing'&&x.date==='2026-07-11')).toBe(false);
      expect(after).toHaveLength(5);
      console.log('ASI_OTA_ATOMIC_PG_PROOF rollback_after_upsert=PASS foreign_scope=PASS replacement=PASS');
      const sutochnoConnection=randomUUID(),sutochnoRun=randomUUID();
      const sutochnoScope={...scope,connectionId:sutochnoConnection};
      const sutochnoMeta={...metadata,cm02SourceId:'sutochno',liveSyncLease:{runId:sutochnoRun,status:'held'}};
      await client.query("INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,metadata) VALUES($1,$2,$3,'other','sutochno',$4)",[sutochnoConnection,ownerSetupId,propertySetupId,sutochnoMeta]);
      await client.query("INSERT INTO public.booking_channel_import_runs(id,connection_id,provider,status,import_type) VALUES($1,$2,'other','running','incremental_sync')",[sutochnoRun,sutochnoConnection]);
      await client.query("UPDATE public.booking_ops_alert_run_locks SET owner_id=$1 WHERE lock_scope=$2",[sutochnoRun,lock]);
      await setLease(sutochnoConnection,sutochnoRun);
      await client.query("INSERT INTO public.booking_channel_imported_objects(connection_id,provider,external_object_id,matched_property_setup_id,matched_property_id) VALUES($1,'other','sutochno:listing',$2,$3)",[sutochnoConnection,propertySetupId,propertyId]);

      await client.query("INSERT INTO public.booking_channel_calendar_snapshots(connection_id,provider,external_object_id,date,availability_status,price_amount) VALUES($1,'other','sutochno:listing','2026-07-10','blocked',100)",[sutochnoConnection]);
      const readSutochno=async()=>({calendar:(await client.query('SELECT * FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 ORDER BY date',[sutochnoConnection])).rows,bookings:(await client.query('SELECT * FROM public.booking_channel_imported_bookings WHERE connection_id=$1 ORDER BY external_booking_id',[sutochnoConnection])).rows,events:(await client.query('SELECT * FROM public.booking_cm_received_events_v1 WHERE connection_id=$1 ORDER BY received_seq',[sutochnoConnection])).rows});
      const originalSutochno=await readSutochno();
      const incomingBookings=['a','b'].map(id=>({external_booking_id:'sutochno:'+id,external_object_id:'sutochno:listing',checkin_date:'2026-07-10',checkout_date:'2026-07-12',status:'confirmed',guest_count:1}));
      const sutochnoCall=()=>client.query('SELECT public.booking_cm_replace_sutochno_import_atomic_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS ok',[sutochnoConnection,sutochnoScope,sutochnoRun,fence,'sutochno:listing','2026-07-10','2026-07-12',JSON.stringify(desired),JSON.stringify(incomingBookings)]);
      await client.query(`CREATE FUNCTION public.fixture_fail_sutochno_booking() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
       IF NEW.external_booking_id='sutochno:b' THEN
        IF NOT EXISTS(SELECT 1 FROM public.booking_channel_calendar_snapshots WHERE connection_id=NEW.connection_id AND date='2026-07-10' AND price_amount=999) OR NOT EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings WHERE connection_id=NEW.connection_id AND external_booking_id='sutochno:a') THEN RAISE EXCEPTION 'fixture_preceding_writes_missing'; END IF;
        RAISE EXCEPTION 'fixture_injected_booking_failure';
       END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_fail_sutochno BEFORE INSERT ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.fixture_fail_sutochno_booking();`);
      await client.query('SAVEPOINT sutochno_stage_failure');await client.query('SET LOCAL ROLE service_role');
      await expect(sutochnoCall()).rejects.toThrow('fixture_injected_booking_failure');
      await client.query('ROLLBACK TO SAVEPOINT sutochno_stage_failure');expect(await readSutochno()).toEqual(originalSutochno);
      await client.query('DROP TRIGGER fixture_fail_sutochno ON public.booking_channel_imported_bookings');
      await client.query('SET LOCAL ROLE service_role');expect((await sutochnoCall()).rows[0].ok).toBe(true);await client.query('RESET ROLE');
      const applied=await readSutochno();expect(applied.bookings).toHaveLength(2);expect(applied.events).toHaveLength(2);expect(applied.calendar).toHaveLength(2);
      await client.query('SET LOCAL ROLE service_role');expect((await sutochnoCall()).rows[0].ok).toBe(true);await client.query('RESET ROLE');
      expect((await readSutochno()).events).toEqual(applied.events);
      const contactSnapshot=(contactRevision:number,name:string)=>cm02ManualRows(normalizeCm02Export({source:'sutochno',accountId,connectionId:sutochnoConnection,providerAccountRef:'fixture-provider',mappings:[{externalObjectId:'listing',propertySetupId}],access:{kind:'normalized_export'}},{format:CM02_FORMAT,source:'sutochno',providerAccountRef:'fixture-provider',objects:[{externalObjectId:'listing',status:'active'}],bookings:['a','b'].map(id=>({externalBookingId:id,externalObjectId:'listing',checkInDate:'2026-07-10',checkOutDate:'2026-07-12',guestCount:1,status:'confirmed',guestSafeName:name,guestContactRef:'contact:opaque',contactRevision})),calendar:[],pricing:[]})).bookings!;
      const contactCall=(rev:number,name:string)=>client.query('SELECT public.booking_cm_replace_sutochno_import_atomic_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS ok',[sutochnoConnection,sutochnoScope,sutochnoRun,fence,'sutochno:listing','2026-07-10','2026-07-12',JSON.stringify(desired),JSON.stringify(contactSnapshot(rev,name))]);
      await client.query('SET LOCAL ROLE service_role');expect((await contactCall(5,'Guest')).rows[0].ok).toBe(true);expect((await contactCall(7,'Guest')).rows[0].ok).toBe(true);
      await client.query('SAVEPOINT import_stale_contact');await expect(contactCall(6,'Old guest')).rejects.toThrow('channel_import_contact_stale_revision');await client.query('ROLLBACK TO SAVEPOINT import_stale_contact');
      await client.query('RESET ROLE');expect((await client.query('SELECT contact_revision::int AS rev,guest_safe_name FROM public.booking_channel_imported_bookings WHERE connection_id=$1 ORDER BY external_booking_id',[sutochnoConnection])).rows).toEqual([{rev:7,guest_safe_name:'Guest'},{rev:7,guest_safe_name:'Guest'}]);
      console.log('ASI_SUTOCHNO_NORMALIZED_CONTACT_IMPORT watermark=PASS stale_contact=PASS');
      console.log('ASI_SUTOCHNO_IMPORT_STAGE rollback_calendar_bookings_receipts=PASS repeated_revision=PASS');
      const publish=(next:typeof fence,owner=sutochnoRun)=>client.query('SELECT public.booking_cm_publish_offline_fence_v1($1,$2,$3) AS row',[sutochnoScope,owner,next]);
      const latest={...fence,revision:3,digest:'c'.repeat(64)};
      await client.query('SET LOCAL ROLE service_role');expect((await publish(latest)).rows[0].row.metadata.cm02OfflineWriteFence).toEqual(latest);
      await client.query('SAVEPOINT stale_publish');await expect(publish(fence)).rejects.toThrow('offline_snapshot_stale');await client.query('ROLLBACK TO SAVEPOINT stale_publish');
      await client.query('SAVEPOINT wrong_owner_publish');await expect(publish({...latest,revision:4},randomUUID())).rejects.toThrow('channel_import_scope_mismatch');await client.query('ROLLBACK TO SAVEPOINT wrong_owner_publish');
      await client.query('RESET ROLE');expect((await client.query('SELECT metadata FROM public.booking_channel_manager_connections WHERE id=$1',[sutochnoConnection])).rows[0].metadata.cm02OfflineWriteFence).toEqual(latest);
      console.log('ASI_OFFLINE_FENCE_CAS stale_revision=PASS wrong_owner=PASS');
      await client.query("UPDATE public.booking_channel_import_runs SET status='completed' WHERE id=$1",[sutochnoRun]);await client.query('DELETE FROM public.booking_ops_alert_run_locks WHERE lock_scope=$1',[lock]);await clearLease();
      const mutate=(table:string,action:string,values:unknown[])=>client.query('SELECT public.booking_cm_mutate_import_entities_v1($1,NULL,$2,$3,$4) AS n',[sutochnoScope,table,action,JSON.stringify(values)]);
      // A manual RPC acquires its own lease. It must not leave the GUC set.
      await client.query('SET LOCAL ROLE service_role');
      const authoritativeBefore=await readSutochno();
      await client.query('SAVEPOINT authoritative_manual_delete');
      await expect(mutate('booking_channel_calendar_snapshots','delete',[{id:authoritativeBefore.calendar[0].id}])).rejects.toThrow('offline_snapshot_authority_required');
      await client.query('ROLLBACK TO SAVEPOINT authoritative_manual_delete');expect(await readSutochno()).toEqual(authoritativeBefore);
      await client.query('RESET ROLE');
      const authoritativeAvitoBefore=await read();
      const avitoCalendar=authoritativeAvitoBefore.find(x=>x.connection_id===connectionId)!;
      await client.query('SET LOCAL ROLE service_role');await client.query('SAVEPOINT avito_authority');
      await expect(client.query('SELECT public.booking_cm_mutate_import_entities_v1($1,NULL,$2,$3,$4)',[scope,'booking_channel_calendar_snapshots','delete',JSON.stringify([{id:avitoCalendar.id}])])).rejects.toThrow('offline_snapshot_authority_required');
      await client.query('ROLLBACK TO SAVEPOINT avito_authority');await client.query('RESET ROLE');expect(await read()).toEqual(authoritativeAvitoBefore);
      console.log('ASI_AVITO_MANUAL_AUTHORITY=PASS');
      const standaloneConnection=randomUUID();const standaloneScope={...sutochnoScope,connectionId:standaloneConnection};
      await client.query("INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,metadata) VALUES($1,$2,$3,'other','sutochno',$4)",[standaloneConnection,ownerSetupId,propertySetupId,{accountId,cm02SourceId:'sutochno'}]);
      const mutateStandalone=(table:string,action:string,values:unknown[])=>client.query('SELECT public.booking_cm_mutate_import_entities_v1($1,NULL,$2,$3,$4) AS n',[standaloneScope,table,action,JSON.stringify(values)]);
      await client.query('SET LOCAL ROLE service_role');
      for(const [table,fields] of [['booking_channel_imported_objects',{external_object_id:'manual:fixture'}],['booking_channel_imported_bookings',{external_booking_id:'manual:booking',external_object_id:'manual:fixture'}],['booking_channel_calendar_snapshots',{external_object_id:'manual:fixture',date:'2026-12-01'}]] as const){
        const id=randomUUID();expect((await mutateStandalone(table,'upsert',[{id,connection_id:standaloneConnection,import_run_id:null,provider:'other',...fields,updated_at:new Date().toISOString()}])).rows[0].n).toBe(1);
        expect((await mutateStandalone(table,'update',[{id,updated_at:new Date().toISOString()}])).rows[0].n).toBe(1);
        await client.query('SAVEPOINT direct_after_rpc');await expect(client.query(`DELETE FROM public.${table} WHERE id=$1`,[id])).rejects.toThrow('channel_import_lease_required');await client.query('ROLLBACK TO SAVEPOINT direct_after_rpc');
        expect((await mutateStandalone(table,'delete',[{id}])).rows[0].n).toBe(1);
      }
      const manualId=randomUUID(),manualToken=randomUUID(),newRecord=randomUUID();
      await mutateStandalone('booking_channel_imported_bookings','upsert',[{id:manualId,connection_id:standaloneConnection,import_run_id:null,provider:'other',external_booking_id:'manual:lease',external_object_id:'manual:fixture'}]);
      const beginManual=()=>client.query('SELECT public.booking_cm_begin_manual_booking_v1($1,$2,$3) AS ok',[standaloneScope,manualId,manualToken]);
      const writeManual=()=>client.query('SELECT public.booking_cm_write_record_fenced_v1($1,$2,$3,$4,true) AS row',[standaloneScope,manualToken,newRecord,{id:newRecord,account_id:accountId,property_id:propertyId,guest_name:'manual fixture'}]);
      await client.query('RESET ROLE');await client.query('SAVEPOINT busy_manual');await client.query("INSERT INTO public.booking_ops_alert_run_locks(lock_scope,owner_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '60 seconds')",[lock,randomUUID()]);await client.query('SET LOCAL ROLE service_role');
      await expect(beginManual()).rejects.toThrow('channel_import_lease_lost');await client.query('ROLLBACK TO SAVEPOINT busy_manual');
      expect((await client.query('SELECT count(*)::int AS n FROM public.booking_ops_records WHERE id=$1',[newRecord])).rows[0].n).toBe(0);
      await client.query('SET LOCAL ROLE service_role');expect((await beginManual()).rows[0].ok).toBe(true);await client.query('RESET ROLE');
      await client.query('SAVEPOINT expired_manual');await client.query("UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()-interval '1 second' WHERE lock_scope=$1",[lock]);await client.query('SET LOCAL ROLE service_role');await expect(writeManual()).rejects.toThrow('channel_import_lease_lost');await client.query('ROLLBACK TO SAVEPOINT expired_manual');
      expect((await client.query('SELECT count(*)::int AS n FROM public.booking_ops_records WHERE id=$1',[newRecord])).rows[0].n).toBe(0);
      await client.query('SET LOCAL ROLE service_role');expect((await writeManual()).rows[0].row.id).toBe(newRecord);
      expect((await client.query('SELECT public.booking_cm_mutate_import_entities_v1($1,$2,$3,$4,$5) AS n',[standaloneScope,manualToken,'booking_channel_imported_bookings','update',JSON.stringify([{id:manualId,import_run_id:manualToken,matched_booking_id:newRecord,match_status:'imported_to_booking_ops'}])])).rows[0].n).toBe(1);
      expect((await client.query('SELECT public.booking_cm_end_manual_booking_v1($1,$2,true) AS ok',[standaloneScope,manualToken])).rows[0].ok).toBe(true);
      console.log('ASI_MANUAL_CREATE_LEASE occupied_before_write=PASS expired_before_write=PASS valid=PASS');
      await client.query('RESET ROLE');console.log('ASI_ENTITY_FENCE_PG no_context_update_delete=PASS expired_update_delete=PASS successor=PASS manual_rpc=PASS');
      // Large retained history: 21 valid non-overlapping 250-night stays.
      // Seed pre-migration calendar history with one missing night, then use
      // the actual service-role RPC with a fresh exact lease.
      const historyConnection=randomUUID(),historyRun=randomUUID();const historyScope={...scope,connectionId:historyConnection};
      await client.query("INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,metadata) VALUES($1,$2,$3,'other','avito',$4)",[historyConnection,ownerSetupId,propertySetupId,{accountId,cm02SourceId:'avito',cm02ExternalObjectId:'history',cm02OfflineWriteFence:fence,liveSyncLease:{runId:historyRun,status:'held'}}]);
      await client.query("INSERT INTO public.booking_channel_import_runs(id,connection_id,provider,status,import_type) VALUES($1,$2,'other','running','initial_sync')",[historyRun,historyConnection]);
      await client.query("INSERT INTO public.booking_ops_alert_run_locks(lock_scope,owner_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '10 minutes') ON CONFLICT(lock_scope) DO UPDATE SET owner_id=excluded.owner_id,expires_at=excluded.expires_at",[lock,historyRun]);
      await setLease(historyConnection,historyRun);
      await client.query("INSERT INTO public.booking_channel_imported_bookings(connection_id,provider,external_booking_id,external_object_id,checkin_date,checkout_date,status,external_revision) SELECT $1,'other','history-'||i,'avito:history',date '2000-01-01'+i*250,date '2000-01-01'+(i+1)*250,'confirmed',1 FROM generate_series(0,20) i",[historyConnection]);
      await client.query('ALTER TABLE public.booking_channel_calendar_snapshots DISABLE TRIGGER USER');
      try{await client.query("INSERT INTO public.booking_channel_calendar_snapshots(connection_id,provider,external_object_id,date,availability_status) SELECT $1,'other','avito:history',date '2000-01-01'+i,'booked' FROM generate_series(0,5249) i WHERE i<>5237",[historyConnection]);}finally{await client.query('ALTER TABLE public.booking_channel_calendar_snapshots ENABLE TRIGGER USER');}
      await clearLease();await client.query('SET LOCAL ROLE service_role');
      expect((await client.query('SELECT public.booking_cm_fill_avito_initial_nights_v1($1,$2,$3) AS n',[historyScope,historyRun,'history'])).rows[0].n).toBe(1);
      expect((await client.query("SELECT count(*)::int AS n FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND availability_status='booked'",[historyConnection])).rows[0].n).toBe(5250);
      expect((await client.query('SELECT public.booking_cm_fill_avito_initial_nights_v1($1,$2,$3) AS n',[historyScope,historyRun,'history'])).rows[0].n).toBe(0);
      await client.query('RESET ROLE');console.log('AVITO_LARGE_RETAINED_HISTORY nights=5250 missing_repaired=1 unchanged_rewrites=0 PASS');




    } finally {
      await client.query('ROLLBACK').catch(()=>undefined);
      await client.end();
    }
  },30000);
});
