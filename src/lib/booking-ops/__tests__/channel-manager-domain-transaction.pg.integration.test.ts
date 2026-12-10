import {Pool} from 'pg';
import * as guestIntake from '../guest-intake-autopilot';
import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {runSutochnoImportTransaction} from '../channel-import-transaction-runtime';
import {runChannelManagerIncrementalSync} from '../channel-manager-live-core';
import {supabase} from '@/lib/supabase';
import {withBookingImportTransaction} from '../channel-import-transaction';
import {runChannelManagerInitialSync} from '../channel-manager-live-core';
import {CM02_FORMAT} from '../channel-manager-provider-import';
const socket=process.env.ASI_DISPOSABLE_PG_SOCKET;
const db=process.env.ASI_BOOKING_DOMAIN_FIXTURE_DB;
const enabled=Boolean(socket&&db==='asi_booking_domain_round11');
describe('real Sutochno domain pipeline on migrated disposable PostgreSQL',()=>{
 it('requires explicit isolated database for mandatory run',()=>expect(process.env.ASI_REQUIRE_BOOKING_DOMAIN_PG!=='1'||enabled).toBe(true));
 it.skipIf(!enabled)('rolls back actual domain writes after failure in a real Booking Ops task',async()=>{
  const pool=new Pool({host:socket,port:Number(process.env.ASI_DISPOSABLE_PG_PORT),database:db,max:2});
  const admin=await pool.connect();const tx=await pool.connect();
  try{
   expect((await admin.query('SELECT current_database() AS name')).rows[0].name).toBe('asi_booking_domain_round11');
   expect((await admin.query('SELECT count(*)::int AS n FROM public.booking_ops_records')).rows[0].n).toBe(0);
   const account=randomUUID(),property=randomUUID(),owner=randomUUID(),setup=randomUUID(),connection=randomUUID();
   await admin.query('INSERT INTO public.accounts(id,name) VALUES($1,$2)',[account,'fixture']);
   await admin.query('INSERT INTO public.properties(id,account_id,name,status) VALUES($1,$2,$3,\'active\')',[property,account,'fixture']);
   await admin.query('INSERT INTO public.booking_owner_setup_profiles(id) VALUES($1)',[owner]);
   await admin.query('INSERT INTO public.booking_property_setup_profiles(id,owner_setup_id,property_id,title) VALUES($1,$2,$3,$4)',[setup,owner,property,'fixture']);
   await admin.query("INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,provider_account_ref,metadata,status) VALUES($1,$2,$3,'other','sutochno','fixture-provider',$4,'import_ready')",[connection,owner,setup,{accountId:account,cm02SourceId:'sutochno',cm02ExternalObjectId:'listing'}]);
   const config={source:'sutochno' as const,accountId:account,connectionId:connection,providerAccountRef:'fixture-provider',mappings:[{externalObjectId:'listing',propertySetupId:setup}],access:{kind:'normalized_export' as const}};
   const snapshot={format:CM02_FORMAT,source:'sutochno',providerAccountRef:'fixture-provider',sourceRevision:1,objects:[{externalObjectId:'listing',title:'fixture',status:'active'}],bookings:[{externalBookingId:'a',externalObjectId:'listing',checkInDate:'2027-01-15',checkOutDate:'2027-01-17',guestCount:1,status:'confirmed',guestSafeName:'Fixture Guest',externalRevision:5,contactRevision:7}],calendar:[{externalObjectId:'listing',date:'2027-01-15',availabilityStatus:'booked'}],pricing:[]};
   const tables=['booking_channel_imported_objects','booking_channel_imported_bookings','booking_channel_calendar_snapshots','booking_ops_records','booking_ops_tasks','booking_lifecycle_gates','booking_ops_lifecycle_states','booking_ops_sla_items','booking_deposits','booking_cleaning_tasks','booking_ops_domain_events','booking_guest_documents','booking_contracts','booking_mvd_reports','booking_linen_tasks','booking_supplies_tasks','booking_physical_readiness','booking_guest_legal_readiness','booking_ops_autopilot_states','booking_ops_lifecycle_decisions','booking_ops_worker_tasks','booking_inbound_intake_events','booking_ops_automation_executions','booking_ops_communication_intents','booking_ops_telegram_drafts'];
   const counts=async()=>Object.fromEntries(await (async()=>{const result:[string,number][]=[];for(const t of tables)result.push([t,(await admin.query('SELECT count(*)::int AS n FROM public.'+t)).rows[0].n]);return result;})());
   const readRows=async()=>{const result:Record<string,unknown>={};for(const table of [...tables,'booking_channel_manager_connections','booking_channel_import_runs','booking_cm_received_events_v1','booking_cm_contact_events_v1','booking_availability_holds','booking_overbooking_conflict_checks','booking_ops_events','booking_ops_lifecycle_events','booking_ops_lifecycle_drafts'])result[table]=(await admin.query('SELECT to_jsonb(t) AS row FROM public.'+table+' t ORDER BY to_jsonb(t)::text')).rows;return result;};
   const network=vi.fn(async()=>{throw Error('fixture_external_io_forbidden');});vi.stubGlobal('fetch',network);
   const before=await counts();expect(Object.values(before).every(n=>n===0)).toBe(true);
   await tx.query('SET ROLE service_role');
   await admin.query('ALTER ROLE service_role LOGIN'); // disposable cluster only
   vi.stubEnv('ASI_CHANNEL_IMPORT_PG_URL','postgresql://service_role@localhost:'+process.env.ASI_DISPOSABLE_PG_PORT+'/'+db+'?host='+encodeURIComponent(socket!));
   // First verify the existing domain pipeline can complete, not merely fail early.
   const result=await runSutochnoImportTransaction(async(client)=>{
     const completed=await runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot}});
     expect((await client.query('SELECT count(*)::int AS n FROM public.booking_ops_communication_intents')).rows[0].n).toBeGreaterThan(0);
     expect((await admin.query('SELECT count(*)::int AS n FROM public.booking_ops_communication_intents')).rows[0].n).toBe(0);
     expect(network).not.toHaveBeenCalled();return completed;
   });
   expect(result.status).not.toBe('failed');const after=await counts();console.log('DOMAIN_SUCCESS_COUNTS',after);expect(after.booking_ops_records).toBe(1);expect(after.booking_ops_tasks).toBeGreaterThan(0);expect(after.booking_lifecycle_gates).toBeGreaterThan(0);expect(after.booking_deposits).toBeGreaterThan(0);expect(after.booking_ops_sla_items).toBeGreaterThan(0);expect(after.booking_ops_communication_intents).toBeGreaterThan(0);console.log('DOMAIN_COMMITTED_OUTBOX visibility_after_commit=PASS');
   const rowsBefore=await readRows();
   await admin.query(`CREATE FUNCTION public.fixture_domain_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings WHERE external_booking_id='sutochno:b') OR NOT EXISTS(SELECT 1 FROM public.booking_channel_calendar_snapshots WHERE date='2027-01-20') OR NOT EXISTS(SELECT 1 FROM public.booking_ops_records WHERE id=NEW.booking_ops_record_id AND booking_id='sutochno:b') THEN RAISE EXCEPTION 'fixture_domain_preceding_writes_missing'; END IF; RAISE EXCEPTION 'fixture_domain_task_failure'; END $$; CREATE TRIGGER fixture_domain_failure BEFORE INSERT ON public.booking_ops_tasks FOR EACH ROW EXECUTE FUNCTION public.fixture_domain_failure()`);
   const second={...snapshot,sourceRevision:2,bookings:[{...snapshot.bookings[0],externalBookingId:'b',checkInDate:'2027-01-20',checkOutDate:'2027-01-22'}],calendar:[{externalObjectId:'listing',date:'2027-01-20',availabilityStatus:'booked'}]};
   await expect(withBookingImportTransaction(tx,()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot:second}}))).rejects.toThrow('fixture_domain_task_failure');
   expect(await counts()).toEqual(after);expect(await readRows()).toEqual(rowsBefore);console.log('DOMAIN_ROLLBACK_COUNTS',after);
   await admin.query('DROP TRIGGER fixture_domain_failure ON public.booking_ops_tasks');
   const realGuestSync=guestIntake.syncGuestIntakeAutopilot;
   const returnFailure=vi.spyOn(guestIntake,'syncGuestIntakeAutopilot').mockImplementationOnce(async(...args)=>{
     const original=await realGuestSync(...args);expect(original.ok).toBe(true);
     // A real domain step has performed its writes on the active tx. Now
     // report a failure result instead of throwing a SQL error.
     return {...original,ok:false,error:'fixture_guest_intake_failure_result'};
   });
   try{
     await expect(withBookingImportTransaction(tx,()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot:second}}))).rejects.toThrow('import_tx_domain_step_failed:guest_intake_sync');
     expect(returnFailure).toHaveBeenCalled();expect(await readRows()).toEqual(rowsBefore);expect(network).not.toHaveBeenCalled();
     console.log('DOMAIN_RETURNED_FAILURE_ROLLBACK exact_rows=PASS external_io=0');
   }finally{returnFailure.mockRestore();}

   await admin.query(`CREATE FUNCTION public.fixture_sla_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NOT EXISTS(SELECT 1 FROM public.booking_ops_records r JOIN public.booking_ops_tasks t ON t.booking_ops_record_id=r.id JOIN public.booking_deposits d ON d.booking_id=r.id JOIN public.booking_lifecycle_gates g ON g.booking_id=r.id::text WHERE r.id=NEW.booking_id AND r.booking_id='sutochno:b') THEN RAISE EXCEPTION 'fixture_sla_preceding_writes_missing'; END IF; RAISE EXCEPTION 'fixture_domain_sla_failure'; END $$; CREATE TRIGGER fixture_sla_failure BEFORE INSERT ON public.booking_ops_sla_items FOR EACH ROW EXECUTE FUNCTION public.fixture_sla_failure()`);
   await expect(withBookingImportTransaction(tx,()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-20',dateTo:'2027-01-22',snapshot:second}}))).rejects.toThrow('fixture_domain_sla_failure');
   expect(await readRows()).toEqual(rowsBefore);console.log('DOMAIN_INCREMENTAL_SLA_ROLLBACK exact_rows=PASS');
   await admin.query('DROP TRIGGER fixture_sla_failure ON public.booking_ops_sla_items');
   const committed=await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-20',dateTo:'2027-01-22',snapshot:second}}));
   expect(committed.cursorCommitted).toBe(true);expect((await counts()).booking_ops_records).toBe(2);console.log('DOMAIN_INCREMENTAL_RETRY commit=PASS');
   const operational=async()=>{const r=(await admin.query("SELECT guest_name,guest_count,normalized_status,check_in_at,check_out_at,reservation_metadata->'channelRevisions'->$1 AS revisions FROM public.booking_ops_records WHERE booking_id='sutochno:a'",[connection])).rows[0];return r;};
   const original=await operational();expect(original.revisions).toMatchObject({booking_revision:5,contact_revision:7});
   const contactOnly={...snapshot,sourceRevision:3,bookings:[{...snapshot.bookings[0],status:'cancelled',externalRevision:4,contactRevision:8,guestSafeName:'Corrected Guest'}]};
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:contactOnly}}))).cursorCommitted).toBe(true);
   expect(await operational()).toMatchObject({guest_name:'Corrected Guest',normalized_status:original.normalized_status,check_in_at:original.check_in_at,check_out_at:original.check_out_at,revisions:{booking_revision:5,contact_revision:8}});
   const bookingOnly={...snapshot,sourceRevision:4,bookings:[{...snapshot.bookings[0],externalRevision:6,contactRevision:7,guestSafeName:'Stale Guest',guestCount:2}]};
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:bookingOnly}}))).cursorCommitted).toBe(true);
   expect(await operational()).toMatchObject({guest_name:'Corrected Guest',guest_count:2,normalized_status:original.normalized_status,revisions:{booking_revision:6,contact_revision:8}});
   console.log('DOMAIN_INDEPENDENT_REVISIONS booking_only=PASS contact_only=PASS stale_cancellation_denied=PASS');
   // Snapshot counter 50 is independent of provider booking revision 6.
   const absent={...snapshot,sourceRevision:50,bookings:[],calendar:[{externalObjectId:'listing',date:'2027-01-15',availabilityStatus:'available'}]};
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:absent}}))).cursorCommitted).toBe(true);
   expect(await operational()).toMatchObject({guest_count:2,normalized_status:'cancelled',revisions:{booking_revision:6,contact_revision:8,snapshot_absence_revision:50}});
   const restored={...snapshot,sourceRevision:51,bookings:[{...snapshot.bookings[0],status:'restored',externalRevision:7,contactRevision:8,guestCount:2}]};
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:restored}}))).cursorCommitted).toBe(true);
   expect(await operational()).toMatchObject({guest_count:2,normalized_status:'confirmed',revisions:{booking_revision:7,contact_revision:8,snapshot_absence_revision:null}});
   const provider100={...restored,sourceRevision:52,bookings:[{...restored.bookings[0],status:'confirmed',externalRevision:100}]};
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:provider100}}))).cursorCommitted).toBe(true);
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:{...absent,sourceRevision:53}}}))).cursorCommitted).toBe(true);
   expect(await operational()).toMatchObject({guest_count:2,normalized_status:'cancelled',revisions:{booking_revision:100,contact_revision:8,snapshot_absence_revision:53}});
   expect((await runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-15',dateTo:'2027-01-17',snapshot:{...restored,sourceRevision:54,bookings:[{...restored.bookings[0],externalRevision:101}]}}}))).cursorCommitted).toBe(true);
   expect(await operational()).toMatchObject({normalized_status:'confirmed',revisions:{booking_revision:101,contact_revision:8,snapshot_absence_revision:null}});
   console.log('DOMAIN_SNAPSHOT_ABSENCE_RESTORE independent_watermarks=PASS');
   const beforeExpiry=await readRows();
   await admin.query(`CREATE FUNCTION public.fixture_expire_domain_lease() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE public.booking_ops_alert_run_locks SET acquired_at=clock_timestamp()-interval '2 seconds', expires_at=clock_timestamp()-interval '1 second' WHERE owner_id=current_setting('app.lease_owner')::uuid; IF NOT FOUND THEN RAISE EXCEPTION 'fixture_domain_lease_missing'; END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_expire_domain_lease AFTER INSERT ON public.booking_ops_tasks FOR EACH ROW EXECUTE FUNCTION public.fixture_expire_domain_lease()`);
   const third={...snapshot,sourceRevision:55,bookings:[{...snapshot.bookings[0],externalBookingId:'c',checkInDate:'2027-01-25',checkOutDate:'2027-01-27'}],calendar:[{externalObjectId:'listing',date:'2027-01-25',availabilityStatus:'booked'}]};
   await expect(withBookingImportTransaction(tx,()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-01-25',dateTo:'2027-01-27',snapshot:third}}))).rejects.toThrow('channel_import_lease_lost');
   expect(await readRows()).toEqual(beforeExpiry);console.log('DOMAIN_LEASE_EXPIRY_ROLLBACK exact_rows=PASS');


   expect(network).not.toHaveBeenCalled();
   await admin.query('DROP TRIGGER fixture_expire_domain_lease ON public.booking_ops_tasks');
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();tx.release(true);admin.release();await pool.end();}
 },120000);
 it.skipIf(!enabled)('Avito accepted revisions, occupied nights, manual match and physical race on actual PostgreSQL',async()=>{
  const pool=new Pool({host:socket,port:Number(process.env.ASI_DISPOSABLE_PG_PORT),database:db,max:2});
  const admin=await pool.connect();const rival=await pool.connect();
  const network=vi.fn(async()=>{throw Error('fixture_external_io_forbidden');});vi.stubGlobal('fetch',network);
  try{
   expect((await admin.query('SELECT current_database() AS name')).rows[0].name).toBe('asi_booking_domain_round11');
   const account=randomUUID(),property=randomUUID(),owner=randomUUID(),setup=randomUUID(),connection=randomUUID();
   await admin.query('INSERT INTO public.accounts(id,name) VALUES($1,$2)',[account,'avito fixture']);
   await admin.query("INSERT INTO public.properties(id,account_id,name,status) VALUES($1,$2,'avito fixture','active')",[property,account]);
   await admin.query('INSERT INTO public.booking_owner_setup_profiles(id) VALUES($1)',[owner]);
   await admin.query("INSERT INTO public.booking_property_setup_profiles(id,owner_setup_id,property_id,title) VALUES($1,$2,$3,'avito fixture')",[setup,owner,property]);
   await admin.query("INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,provider_account_ref,metadata,status) VALUES($1,$2,$3,'other','avito','fixture-avito',$4,'import_ready')",[connection,owner,setup,{accountId:account,cm02SourceId:'avito',cm02ExternalObjectId:'listing'}]);
   await admin.query('ALTER ROLE service_role LOGIN');
   vi.stubEnv('ASI_CHANNEL_IMPORT_PG_URL','postgresql://service_role@localhost:'+process.env.ASI_DISPOSABLE_PG_PORT+'/'+db+'?host='+encodeURIComponent(socket!));
   const config={source:'avito' as const,accountId:account,connectionId:connection,providerAccountRef:'fixture-avito',mappings:[{externalObjectId:'listing',propertySetupId:setup}],access:{kind:'normalized_export' as const}};
   const stay={externalBookingId:'avito-a',externalObjectId:'listing',checkInDate:'2027-02-15',checkOutDate:'2027-02-17',guestCount:1,status:'confirmed',guestSafeName:'Fixture Guest',contactRevision:7};
   const snapshot={format:CM02_FORMAT,source:'avito',providerAccountRef:'fixture-avito',sourceRevision:100,objects:[{externalObjectId:'listing',title:'fixture',status:'active'}],bookings:[stay],calendar:[{externalObjectId:'listing',date:'2027-02-15',availabilityStatus:'booked'}],pricing:[]};
   // The very first normalized export may have no sourceRevision. The
   // projection still owns the derived occupancy and must remember the base.
   const {sourceRevision:unusedRevision,...withoutRevision}=snapshot;
   const first=await runSutochnoImportTransaction(()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot:{...withoutRevision,bookings:[{...stay,checkOutDate:'2027-02-18'}],calendar:[...snapshot.calendar,{externalObjectId:'listing',date:'2027-02-17',availabilityStatus:'available'}]}}}));expect(first.status).not.toBe('failed');
   const firstNight=async()=>(await admin.query("SELECT availability_status,raw_snapshot FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date='2027-02-17'",[connection])).rows[0];
   expect(await firstNight()).toMatchObject({availability_status:'booked',raw_snapshot:{accepted_booking_occupancy:true,accepted_booking_base_status:'available'}});
   expect((await admin.query("SELECT metadata->'cm02OfflineInitial'->'revision' AS rev FROM public.booking_channel_manager_connections WHERE id=$1",[connection])).rows[0].rev).toBeNull();
   const initial=await runSutochnoImportTransaction(()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot}}));expect(initial.status).not.toBe('failed');
   expect(await firstNight()).toMatchObject({availability_status:'available'});expect((await firstNight()).raw_snapshot.accepted_booking_occupancy).toBeUndefined();
   console.log('AVITO_FIRST_REVISIONLESS provenance=PASS later_shortening_releases=PASS');
   const read=async()=> (await admin.query("SELECT b.id AS imported_id,b.matched_booking_id,b.status AS imported_status,b.external_revision::int AS booking_revision,b.snapshot_revision::int AS snapshot_revision,b.contact_revision::int AS contact_revision,r.normalized_status,r.guest_name,r.guest_count,r.reservation_metadata->'channelRevisions'->($1::text) AS revisions FROM public.booking_channel_imported_bookings b JOIN public.booking_ops_records r ON r.id=b.matched_booking_id WHERE b.connection_id=$1::uuid AND b.external_booking_id='avito:avito-a'",[connection])).rows[0];
   const baseline=await read();expect(baseline).toMatchObject({booking_revision:null,snapshot_revision:100,contact_revision:7,imported_status:'confirmed'});
   const delta=async(s:unknown)=>runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:'2027-02-15',dateTo:'2027-02-17',snapshot:s}}));
   expect((await delta({...snapshot,sourceRevision:101,bookings:[{...stay,externalRevision:6,guestCount:2}]})).cursorCommitted).toBe(true);
   expect(await read()).toMatchObject({booking_revision:6,snapshot_revision:101,contact_revision:7,guest_count:2});
   expect((await delta({...snapshot,sourceRevision:102,bookings:[{...stay,externalRevision:5,contactRevision:8,status:'cancelled',guestSafeName:'Corrected',guestCount:9}],calendar:[{...snapshot.calendar[0],availabilityStatus:'available'}]})).cursorCommitted).toBe(true);
   const accepted=await read();expect(accepted).toMatchObject({booking_revision:6,snapshot_revision:102,contact_revision:8,imported_status:'confirmed',normalized_status:baseline.normalized_status,guest_name:'Corrected',guest_count:2,revisions:{booking_revision:6,contact_revision:8,snapshot_revision:102}});
   expect((await admin.query("SELECT date::text,availability_status FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 ORDER BY date",[connection])).rows).toEqual([{date:'2027-02-15',availability_status:'booked'},{date:'2027-02-16',availability_status:'booked'}]);
   console.log('AVITO_ACCEPTED_STATE stale_cancellation=DENIED contact=ACCEPTED snapshot100_booking6=PASS occupied_nights=PASS');
   const reinitial=await runSutochnoImportTransaction(()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot:{...snapshot,sourceRevision:103,bookings:[{...stay,externalRevision:5,contactRevision:9,status:'cancelled',guestSafeName:'Corrected',guestCount:9}],calendar:[{externalObjectId:'listing',date:'2027-02-16',availabilityStatus:'available'}]}}}));expect(reinitial.status).not.toBe('failed');
   expect(await read()).toMatchObject({booking_revision:6,contact_revision:9,imported_status:'confirmed',guest_count:2});
   expect((await admin.query("SELECT availability_status FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date='2027-02-16'",[connection])).rows[0].availability_status).toBe('booked');
   console.log('AVITO_REINITIAL_ACCEPTED_OCCUPANCY later_night=PASS');
   const expanded=await runSutochnoImportTransaction(()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot:{...snapshot,sourceRevision:104,bookings:[{...stay,externalRevision:7,contactRevision:9,checkOutDate:'2027-02-19',guestCount:2}],calendar:[],pricing:[]}}}));expect(expanded.status).not.toBe('failed');
   expect(await read()).toMatchObject({booking_revision:7,snapshot_revision:104,contact_revision:9,imported_status:'confirmed'});
   expect((await admin.query("SELECT date::text,availability_status FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 ORDER BY date",[connection])).rows).toEqual(['2027-02-15','2027-02-16','2027-02-17','2027-02-18'].map(date=>({date,availability_status:'booked'})));
   console.log('AVITO_INITIAL_EXPANDED_STAY missing_nights_upsert=PASS');
   // Simulate a historical incomplete calendar before the migration. Only
   // the disposable fixture owner can remove the occupied row this way.
   await admin.query('ALTER TABLE public.booking_channel_calendar_snapshots DISABLE TRIGGER USER');
   try{expect((await admin.query("DELETE FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date='2027-02-17'",[connection])).rowCount).toBe(1);}finally{await admin.query('ALTER TABLE public.booking_channel_calendar_snapshots ENABLE TRIGGER USER');}
   const reimport=(revision:number,bookings:unknown[],calendar:unknown[]=[],pricing:unknown[]=[])=>runSutochnoImportTransaction(()=>runChannelManagerInitialSync({connectionId:connection,providerImport:{config,snapshot:{...snapshot,sourceRevision:revision,bookings,calendar,pricing}}}));
   const independent={...stay,externalBookingId:'avito-independent',checkInDate:'2027-02-22',checkOutDate:'2027-02-24',externalRevision:1};
   expect((await reimport(105,[independent],[{externalObjectId:'listing',date:'2027-02-19',availabilityStatus:'blocked'}],[{externalObjectId:'listing',date:'2027-02-18',priceMinor:123400,currency:'RUB'}])).status).not.toBe('failed');
   expect(await read()).toMatchObject({booking_revision:7,snapshot_revision:104,imported_status:'confirmed'});
   expect((await admin.query("SELECT availability_status FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date='2027-02-17'",[connection])).rows[0]).toMatchObject({availability_status:'booked'});
   console.log('AVITO_OMITTED_ACCEPTED_STAY historical_missing_night_restored=PASS');
   expect((await reimport(106,[{...stay,externalRevision:8,contactRevision:9,checkOutDate:'2027-02-17',guestCount:2}])).status).not.toBe('failed');
   expect(await read()).toMatchObject({booking_revision:8,snapshot_revision:106,imported_status:'confirmed'});
   const nights=(await admin.query("SELECT date::text,availability_status,price_amount::float AS price FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 ORDER BY date",[connection])).rows;
   expect(nights.some(r=>r.date==='2027-02-17')).toBe(false);
   expect(nights).toEqual(expect.arrayContaining([{date:'2027-02-18',availability_status:'unknown',price:1234},{date:'2027-02-19',availability_status:'blocked',price:null},{date:'2027-02-22',availability_status:'booked',price:null},{date:'2027-02-23',availability_status:'booked',price:null}]));
   console.log('AVITO_SHORTENED_STAY synthetic_released=PASS tariff_preserved=PASS manual_block_preserved=PASS other_stay_preserved=PASS');
   const narrowDelta=(revision:number,bookings:unknown[],from:string,to:string)=>runSutochnoImportTransaction(()=>runChannelManagerIncrementalSync({connectionId:connection,authoritativeOfflineSnapshot:{dateFrom:from,dateTo:to,snapshot:{...snapshot,sourceRevision:revision,bookings,calendar:[],pricing:[]}}}));
   expect((await narrowDelta(107,[{...independent,externalRevision:2,status:'cancelled'}],'2027-02-22','2027-02-22')).cursorCommitted).toBe(true);
   expect((await admin.query("SELECT count(*)::int AS n FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date BETWEEN '2027-02-22' AND '2027-02-23'",[connection])).rows[0].n).toBe(0);
   expect((await admin.query("SELECT status FROM public.booking_channel_imported_bookings WHERE connection_id=$1 AND external_booking_id='avito:avito-independent'",[connection])).rows[0].status).toBe('cancelled');
   console.log('AVITO_CANCELLED_STAY synthetic_nights_removed=PASS');
   console.log('AVITO_INCREMENTAL_CANCEL outside_window_night_removed=PASS');
   expect((await reimport(108,[{...stay,externalRevision:9,contactRevision:9,checkOutDate:'2027-02-19',guestCount:2}])).status).not.toBe('failed');
   expect((await narrowDelta(109,[{...stay,externalRevision:10,contactRevision:9,checkOutDate:'2027-02-17',guestCount:2}],'2027-02-15','2027-02-16')).cursorCommitted).toBe(true);
   expect((await admin.query("SELECT count(*)::int AS n FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date='2027-02-17'",[connection])).rows[0].n).toBe(0);
   expect((await admin.query("SELECT availability_status,price_amount::float AS price FROM public.booking_channel_calendar_snapshots WHERE connection_id=$1 AND date='2027-02-18'",[connection])).rows[0]).toEqual({availability_status:'unknown',price:1234});
   console.log('AVITO_INCREMENTAL_SHORTEN outside_window_night_removed=PASS tariff_preserved=PASS');
   expect((await reimport(110,[{...stay,externalRevision:11,contactRevision:9,checkOutDate:'2027-02-19',guestCount:2}])).status).not.toBe('failed');


   // Create a second imported row with the same dates; it is only a possible duplicate.
   const duplicate={...stay,externalBookingId:'avito-b',guestSafeName:'Corrected',externalRevision:1,status:'cancelled',checkOutDate:'2027-02-19'};
   expect((await delta({...snapshot,sourceRevision:111,bookings:[duplicate]})).cursorCommitted).toBe(true);
   const candidate=(await admin.query("SELECT id,match_status,matched_booking_id FROM public.booking_channel_imported_bookings WHERE connection_id=$1 AND external_booking_id='avito:avito-b'",[connection])).rows[0];expect(candidate.match_status).toBe('possible_duplicate');
   const wrong=randomUUID();await admin.query("INSERT INTO public.booking_ops_records(id,account_id,property_id,booking_id,ota_source,check_in_at,check_out_at,normalized_status) VALUES($1,$2,$3,'avito:unrelated','channel_manager','2027-02-15','2027-02-17','confirmed')",[wrong,account,property]);
   const scope={connectionId:connection,ownerSetupId:owner,propertySetupId:setup,propertyId:property,accountId:account};
   await rival.query('SET ROLE service_role');
   await expect(rival.query('SELECT public.booking_cm_mutate_import_entities_v1($1,NULL,$2,$3,$4)',[scope,'booking_channel_imported_bookings','update',JSON.stringify([{id:accepted.imported_id,matched_booking_id:wrong,match_status:'matched'}])])).rejects.toThrow('channel_import_match_identity_immutable');
   expect((await read()).matched_booking_id).toBe(accepted.matched_booking_id);
   await expect(rival.query('SELECT public.booking_cm_mutate_import_entities_v1($1,NULL,$2,$3,$4)',[scope,'booking_channel_imported_bookings','update',JSON.stringify([{id:candidate.id,matched_booking_id:wrong,match_status:'matched'}])])).rejects.toThrow('channel_import_match_identity_mismatch');
   expect((await admin.query('SELECT match_status,matched_booking_id FROM public.booking_channel_imported_bookings WHERE id=$1',[candidate.id])).rows[0]).toMatchObject({match_status:'possible_duplicate',matched_booking_id:candidate.matched_booking_id});
   console.log('OTA_MATCH_SAME_PROPERTY unrelated_rebind=DENIED unrelated_new_binding=DENIED');
   const goodOrder=randomUUID(),legacyOrder=randomUUID(),boundPayment=randomUUID(),legacyPayment=randomUUID();
   await admin.query("INSERT INTO public.ru_asi_subscription_orders(id,account_id,property_ids,amount_minor,provider_payment_id,provider_merchant_ref,starts_at,ends_at) VALUES($1,$2,ARRAY[$3::text],5000,$4,'shop-original',now(),now()+interval '30 days'),($5,$2,ARRAY[$3::text],5000,$6,NULL,now(),now()+interval '30 days')",[goodOrder,account,property,boundPayment,legacyOrder,legacyPayment]);
   const settle=(id:string,payment:string,merchant:string)=>rival.query("SELECT public.ru_asi_settle_unified_subscription($1,$2,5000,'RUB','paid',$3) AS ok",[id,payment,merchant]);
   expect((await settle(goodOrder,boundPayment,'shop-foreign')).rows[0].ok).toBe(false);
   expect((await settle(legacyOrder,legacyPayment,'shop-original')).rows[0].ok).toBe(false);
   expect((await settle(goodOrder,boundPayment,'shop-original')).rows[0].ok).toBe(true);
   expect((await admin.query('SELECT status FROM public.ru_asi_subscription_orders WHERE id=$1',[legacyOrder])).rows[0].status).toBe('pending');
   console.log('UNIFIED_MERCHANT correct=PASS cross_shop=DENIED unknown_legacy=DENIED');

   // True two-session race: a waiting UPDATE/INSERT loses after the winner commits.
   const ids=[randomUUID(),randomUUID()];for(const id of ids)await admin.query("INSERT INTO public.booking_ops_records(id,account_id,property_id,booking_id,normalized_status) VALUES($1::uuid,$2,$3,$1::text,'confirmed')",[id,account,property]);
   const checkin=(c:typeof admin,id:string)=>c.query("INSERT INTO public.booking_lifecycle_gates(booking_id,gate_key,status,source,completed_at) VALUES($1,'guest_checked_in','completed','admin',clock_timestamp()) ON CONFLICT(booking_id,gate_key) DO UPDATE SET status='completed'",[id]);
   const cancel=(c:typeof admin,id:string)=>c.query("UPDATE public.booking_ops_records SET normalized_status='cancelled' WHERE id=$1",[id]);
   const state=async(id:string)=>(await admin.query("SELECT normalized_status,(SELECT count(*)::int FROM public.booking_lifecycle_gates WHERE booking_id=$1::text AND gate_key='guest_checked_in' AND status='completed') AS gate FROM public.booking_ops_records WHERE id=$1::uuid",[id])).rows[0];
   const race=async(id:string,first:'checkin'|'cancel')=>{
    await admin.query('BEGIN');await admin.query('SET LOCAL ROLE service_role');await (first==='checkin'?checkin(admin,id):cancel(admin,id));
    let completed=false;const loser=(first==='checkin'?cancel(rival,id):checkin(rival,id)).then(()=>({ok:true,message:''}),e=>({ok:false,message:String(e.message)})).finally(()=>{completed=true;});
    await new Promise(resolve=>setTimeout(resolve,100));expect(completed).toBe(false);await admin.query('COMMIT');expect(await loser).toMatchObject({ok:false,message:expect.stringContaining('physical_lifecycle_operator_review_required')});
   };
   await race(ids[0],'checkin');expect(await state(ids[0])).toEqual({normalized_status:'checked_in',gate:1});
   await race(ids[1],'cancel');expect(await state(ids[1])).toEqual({normalized_status:'cancelled',gate:0});
   console.log('PHYSICAL_RACE two_sessions checkin_first=PASS cancellation_first=PASS');
   expect(network).not.toHaveBeenCalled();
  }finally{await admin.query('ROLLBACK').catch(()=>undefined);vi.unstubAllGlobals();vi.unstubAllEnvs();rival.release(true);admin.release();await pool.end();}
 },120000);
});
