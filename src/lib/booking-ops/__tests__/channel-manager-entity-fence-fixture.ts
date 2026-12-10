// In-memory adapter for unit tests. PostgreSQL integration tests exercise the
// actual trigger, row locks, expiry and transaction rollback.
import {createHash,randomUUID} from 'node:crypto';
type Row=Record<string,any>;
type Rows=(table:string)=>Row[];
const liveKinds=['initial_sync','incremental_sync','reconciliation_recovery'];
const fail=(message:string)=>({data:null,error:{message}});
export function fixturePropertyLease(rows:Rows,name:string,args:Row){
 const key=String(args.p_lock_scope??''),owner=String(args.p_owner_id??'');
 const locks=rows('booking_ops_alert_run_locks'),old=locks.find(r=>r.lock_scope===key),now=Date.now();
 const valid=Boolean(old&&old.owner_id===owner&&Number(old.expires_at)>now);
 if(name==='release_booking_ops_alert_run_lock'){if(old?.owner_id===owner)locks.splice(locks.indexOf(old),1);return {data:true,error:null};}
 if(name==='booking_cm_renew_live_lease_v1'&&!valid)return {data:false,error:null};
 if(old&&Number(old.expires_at)>now&&old.owner_id!==owner)return {data:false,error:null};
 const value={lock_scope:key,owner_id:owner,expires_at:now+900000};if(old)Object.assign(old,value);else locks.push(value);return {data:true,error:null};
}
export function fixtureEntityMutation(rows:Rows,args:Row){
 const s=args.p_scope as Row|undefined,c=rows('booking_channel_manager_connections').find(r=>r.id===s?.connectionId);
 const setup=rows('booking_property_setup_profiles').find(r=>r.id===c?.property_setup_id&&r.owner_setup_id===c?.owner_setup_id);
 const property=rows('properties').find(r=>r.id===setup?.property_id);
 if(!s||!c||!setup||!property||s.ownerSetupId!==c.owner_setup_id||s.propertySetupId!==setup.id||s.propertyId!==property.id||(s.accountId!=null&&s.accountId!==property.account_id)||(c.metadata?.accountId!=null&&c.metadata.accountId!==property.account_id))return fail('channel_import_scope_mismatch');
 const run=args.p_run_id?rows('booking_channel_import_runs').find(r=>r.id===args.p_run_id&&r.connection_id===c.id&&r.provider===c.provider&&r.status==='running'):null;
 if(args.p_run_id&&!run)return fail('channel_import_run_lost');
 const key='channel-import:'+createHash('sha256').update(JSON.stringify([property.account_id,property.id])).digest('hex');
 const lease=rows('booking_ops_alert_run_locks').find(r=>r.lock_scope===key&&Number(r.expires_at)>Date.now());
 if(run&&(liveKinds.includes(run.import_type)||run.metadata?.manualBookingCreate===true)){
  if((!run.metadata?.manualBookingCreate&&(c.metadata?.liveSyncLease?.runId!==run.id||c.metadata?.liveSyncLease?.status!=='held'))||lease?.owner_id!==run.id)return fail('channel_import_lease_lost');
 }else if(lease||rows('booking_channel_import_runs').some(r=>r.connection_id===c.id&&r.status==='running'&&liveKinds.includes(r.import_type)))return fail('channel_import_lease_lost');
 const keys:Record<string,string[]>={booking_channel_imported_objects:['connection_id','external_object_id'],booking_channel_imported_bookings:['connection_id','external_booking_id'],booking_channel_calendar_snapshots:['connection_id','external_object_id','date']};
 const table=String(args.p_entity),action=args.p_action,values=args.p_values as Row[];
 if(!keys[table]||!['upsert','update','delete'].includes(action)||!Array.isArray(values)||values.length>500)return fail('channel_import_mutation_invalid');
 const actual=rows(table),draft=actual.map(r=>({...r}));
 for(const row of values){
  if(!row?.id)return fail('channel_import_mutation_invalid');
  if(row.matched_booking_id&&!rows('booking_ops_records').some(r=>r.id===row.matched_booking_id&&r.account_id===property.account_id&&r.property_id===property.id))return fail('channel_import_record_scope_mismatch');
  if(row.matched_property_setup_id){const ps=rows('booking_property_setup_profiles').find(r=>r.id===row.matched_property_setup_id&&r.owner_setup_id===c.owner_setup_id);if(!ps||!rows('properties').some(r=>r.id===ps.property_id&&r.account_id===property.account_id&&(!row.matched_property_id||r.id===row.matched_property_id)))return fail('channel_import_record_scope_mismatch');}
  if(action==='upsert'){
   if(row.connection_id!==c.id||row.provider!==c.provider||(row.import_run_id??null)!==(args.p_run_id??null))return fail('channel_import_scope_mismatch');
   const existing=draft.find(r=>keys[table].every(k=>r[k]===row[k]));
   if(existing){const immutable=new Set(['id','connection_id','provider','created_at','external_booking_id','external_object_id','date','matched_booking_id','matched_property_setup_id','matched_property_id','match_status']);for(const [k,v] of Object.entries(row))if(!immutable.has(k))existing[k]=v;}
   else draft.push({...row});
  }else{
   const i=draft.findIndex(r=>r.id===row.id&&r.connection_id===c.id&&r.provider===c.provider);if(i<0)return fail('channel_import_mutation_scope_lost');
   if(action==='delete')draft.splice(i,1);else {const allowed=['id','import_run_id','match_status','matched_booking_id','matched_property_setup_id','matched_property_id','updated_at'];if(Object.keys(row).some(k=>!allowed.includes(k)))return fail('channel_import_mutation_invalid');Object.assign(draft[i],row);}
  }
 }
 // Preserve fixture references for existing tests, while applying only after
 // the entire batch has passed validation.
 const next=draft.map(r=>{const old=actual.find(x=>x.id===r.id);return old?Object.assign(old,r):r;});actual.splice(0,actual.length,...next);
 return {data:values.length,error:null};
}

export const manualLeaseRpcNames=['booking_cm_begin_manual_booking_v1','booking_cm_end_manual_booking_v1','booking_cm_assert_record_lease_v1'];
export function fixtureManualLease(rows:Rows,name:string,args:Row){
 const s=args.p_scope as Row,c=rows('booking_channel_manager_connections').find(r=>r.id===s.connectionId);
 const setup=rows('booking_property_setup_profiles').find(r=>r.id===c?.property_setup_id&&r.owner_setup_id===c?.owner_setup_id);
 const property=rows('properties').find(r=>r.id===setup?.property_id);
 if(!c||!setup||!property||s.ownerSetupId!==c.owner_setup_id||s.propertySetupId!==setup.id||s.propertyId!==property.id||s.accountId!==property.account_id||(c.metadata?.accountId!=null&&c.metadata.accountId!==s.accountId))return fail('channel_import_scope_mismatch');
 const key='channel-import:'+createHash('sha256').update(JSON.stringify([s.accountId,s.propertyId])).digest('hex');
 const token=args.p_token??args.p_run_id,locks=rows('booking_ops_alert_run_locks'),lease=locks.find(r=>r.lock_scope===key&&r.expires_at>Date.now());
 const runs=rows('booking_channel_import_runs'),run=runs.find(r=>r.id===token&&r.connection_id===c.id&&r.status==='running');
 const valid=Boolean(run&&lease?.owner_id===token&&(run.metadata?.manualBookingCreate||(c.metadata?.liveSyncLease?.runId===token&&c.metadata?.liveSyncLease?.status==='held')));
 if(name==='booking_cm_assert_record_lease_v1')return valid?{data:new Date(lease!.expires_at).toISOString(),error:null}:fail('channel_import_lease_lost');
 if(name==='booking_cm_begin_manual_booking_v1'){
  if(!rows('booking_channel_imported_bookings').some(r=>r.id===args.p_imported_id&&r.connection_id===c.id&&r.provider===c.provider))return fail('channel_import_scope_mismatch');
  if(lease||runs.some(r=>r.connection_id===c.id&&r.status==='running'&&liveKinds.includes(r.import_type)))return fail('channel_import_lease_lost');
  const old=locks.find(r=>r.lock_scope===key),value={lock_scope:key,owner_id:token,expires_at:Date.now()+900000};if(old)Object.assign(old,value);else locks.push(value);
  runs.push({id:token,connection_id:c.id,provider:c.provider,status:'running',import_type:'manual_snapshot',metadata:{manualBookingCreate:true,importedBookingId:args.p_imported_id}});
  return {data:true,error:null};
 }
 if(!run?.metadata?.manualBookingCreate||(args.p_success&&!valid))return fail('channel_import_lease_lost');
 run.status=args.p_success?'completed':'failed';const owned=locks.find(r=>r.lock_scope===key&&r.owner_id===token);if(owned)locks.splice(locks.indexOf(owned),1);return {data:true,error:null};
}

export function fixtureAvitoInitialNights(rows:Rows,args:Row){
 const s=args.p_scope as Row,connection=rows('booking_channel_manager_connections').find(r=>r.id===s.connectionId);
 const lease=fixtureManualLease(rows,'booking_cm_assert_record_lease_v1',args);if(lease.error)return lease;
 const run=rows('booking_channel_import_runs').find(r=>r.id===args.p_run_id&&r.connection_id===s.connectionId&&['initial_sync','incremental_sync'].includes(r.import_type)&&r.status==='running');
 if(!run||connection?.source_id!=='avito'||connection?.metadata?.cm02ExternalObjectId!==args.p_external_object_id)return fail('channel_import_scope_mismatch');
 const external='avito:'+args.p_external_object_id,dates=new Set<string>();
 for(const b of rows('booking_channel_imported_bookings').filter(r=>r.connection_id===connection.id&&r.provider===connection.provider&&r.external_object_id===external&&['confirmed','modified'].includes(r.status))){
 const start=Date.parse(b.checkin_date),end=Date.parse(b.checkout_date),count=(end-start)/86400000;if(!Number.isInteger(count)||count<1)return fail('offline_snapshot_calendar_limit');for(let d=start;d<end;d+=86400000)dates.add(new Date(d).toISOString().slice(0,10));
 }
 const calendar=rows('booking_channel_calendar_snapshots');for(const date of dates){const old=calendar.find(r=>r.connection_id===connection.id&&r.external_object_id===external&&r.date===date);if(old){old.availability_status=old.availability_status==='blocked'?'blocked':'booked';old.import_run_id=run.id;old.raw_snapshot={...old.raw_snapshot,accepted_booking_occupancy:true};}else calendar.push({id:randomUUID(),connection_id:connection.id,provider:connection.provider,external_object_id:external,import_run_id:run.id,date,availability_status:'booked',raw_snapshot:{accepted_booking_occupancy:true}});}
 return {data:dates.size,error:null};
}
