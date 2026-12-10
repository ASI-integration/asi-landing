import {createHash} from 'node:crypto';
import {supabase} from '@/lib/supabase';
import {loadDraft} from './service';
import {connectionPropertyId} from './identity';
import {CM02_SOURCES,cm02StorageProvider,normalizeCm02Export,validateCm02Config,type Cm02Source} from '@/lib/booking-ops/channel-manager-provider-import';
import {initializeChannelManagerConnection,getChannelManagerConnectionStatus,listChannelManagerConnections,listChannelImportRuns,getChannelImportConflicts} from '@/lib/booking-ops/channel-manager-access-import';
import {resolveChannelManagerConnectionScope} from '@/lib/booking-ops/channel-manager-scope';
import {runChannelManagerInitialSync} from '@/lib/booking-ops/channel-manager-live-core';
import type {RentalConnectionDraft} from './model';
const uuid=(scope:string)=>{const h=createHash('sha256').update(scope).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
function reviewScope(connection: Awaited<ReturnType<typeof listChannelManagerConnections>>[number], accountId: string, propertyId: string) {
 return createHash('sha256').update(JSON.stringify([connection.id, accountId, propertyId,
   connection.propertySetupId, connection.provider, connection.sourceId, connection.providerAccountRef,
   connection.metadata.cm02SourceId, connection.metadata.cm02ExternalObjectId])).digest('hex');
}
function requireOk(ok:unknown,code:string):asserts ok {if(!ok)throw new Error(code);}
export function selectedImportSources(draft:RentalConnectionDraft):Cm02Source[]{
 const requested=[...draft.channels.filter(s=>s!=='direct'),...(draft.manager==='none_yet'?[]:[draft.manager])];
 requireOk(requested.every(s=>(CM02_SOURCES as readonly string[]).includes(s)),'unsupported_source_requires_review');
 return [...new Set(requested)] as Cm02Source[];
}
async function resolveDraftForProperty(accountId:string,propertyId:string){
 if(connectionPropertyId(accountId)===propertyId)return loadDraft(accountId);
 const {data,error}=await supabase.from('ru_rental_connection_drafts').select('slot,draft').eq('account_id',accountId);
 requireOk(!error,'draft_unavailable');
 const row=(data??[]).find(r=>connectionPropertyId(accountId,String(r.slot))===propertyId);
 requireOk(row,'property_draft_required');return row.draft as RentalConnectionDraft;
}
async function ownedProperty(propertyId:string){
 const {data,error}=await supabase.from('properties').select('id,account_id,name').eq('id',propertyId).maybeSingle();
 requireOk(!error&&data&&typeof data.account_id==='string','property_scope_unavailable');
 return {id:String(data.id),accountId:String(data.account_id),name:String(data.name??'')};
}
async function existingSetup(propertyId:string,accountId:string){
 const {data,error}=await supabase.from('booking_property_setup_profiles').select('id,owner_setup_id,metadata').eq('property_id',propertyId);
 requireOk(!error&&(!data||data.length<=1),'property_setup_ambiguous');
 const row=data?.[0];if(!row)return null;
 const owner=await supabase.from('booking_owner_setup_profiles').select('id,metadata').eq('id',row.owner_setup_id).maybeSingle();
 requireOk(!owner.error&&owner.data?.metadata?.accountId===accountId&&row.metadata?.accountId===accountId,'account_scope_mismatch');
 return String(row.id);
}
async function ensureSetup(propertyId:string,accountId:string,name:string){
 const existing=await existingSetup(propertyId,accountId);if(existing)return existing;
 const ownerId=uuid('asi:ru:setup:owner:'+accountId);
 const setupId=uuid('asi:ru:setup:property:'+accountId+':'+propertyId);
 const owner=await supabase.from('booking_owner_setup_profiles').upsert({id:ownerId,status:'data_collection_started',metadata:{accountId}},{onConflict:'id',ignoreDuplicates:true});
 requireOk(!owner.error,'owner_setup_failed');
 const setup=await supabase.from('booking_property_setup_profiles').upsert({id:setupId,owner_setup_id:ownerId,property_id:propertyId,title:name,status:'collecting_data',metadata:{accountId}},{onConflict:'id',ignoreDuplicates:true});
 requireOk(!setup.error,'property_setup_failed');
 const checked=await existingSetup(propertyId,accountId);requireOk(checked===setupId,'account_scope_mismatch');return checked;
}
/** Ops-admin only. Reference and mapping are an explicit reviewed selection,
 * not inferred from the file or browser owner payload. No OTA transport. */
export async function runReviewedRentalImport(input:{propertyId:string;source:unknown;providerAccountRef:unknown;externalObjectId:unknown;snapshot:unknown}){
 const property=await ownedProperty(input.propertyId);
 const draft=await resolveDraftForProperty(property.accountId,property.id);
 requireOk(draft.step===3,'property_setup_required');
 const source=input.source as Cm02Source;
 requireOk(selectedImportSources(draft).includes(source),'source_not_selected');
 // Validate entire file before creating any setup or connection records.
 const placeholder=validateCm02Config({source,accountId:property.accountId,connectionId:'pending',providerAccountRef:input.providerAccountRef,
  mappings:[{externalObjectId:input.externalObjectId,propertySetupId:'pending'}],access:{kind:'normalized_export'}});
 normalizeCm02Export(placeholder,input.snapshot);
 const setupId=await ensureSetup(property.id,property.accountId,property.name);
 const c=await initializeChannelManagerConnection(setupId,cm02StorageProvider(source),{accountId:property.accountId,cm02SourceId:source});
 const scope=await resolveChannelManagerConnectionScope(c);
 requireOk(scope.accountId===property.accountId&&scope.propertyId===property.id&&scope.propertySetupId===setupId,'account_scope_mismatch');
 const external=placeholder.mappings[0].externalObjectId;
 requireOk(c.metadata.cm02ExternalObjectId===undefined||c.metadata.cm02ExternalObjectId===external,'binding_mismatch');
 if(!c.providerAccountRef){
   // A concurrent binding wins; re-read and compare exactly before import.
   const {error}=await supabase.from('booking_channel_manager_connections').update({provider_account_ref:placeholder.providerAccountRef,metadata:{...c.metadata,cm02ExternalObjectId:external}})
     .eq('id',c.id).eq('property_setup_id',setupId).is('provider_account_ref',null);
   requireOk(!error,'binding_failed');
 }
 const checked=await getChannelManagerConnectionStatus(c.id);
 requireOk(checked?.providerAccountRef===placeholder.providerAccountRef&&checked.metadata.cm02ExternalObjectId===external,'binding_mismatch');
 const config=validateCm02Config({...placeholder,connectionId:c.id,mappings:[{externalObjectId:external,propertySetupId:setupId}]});
 const result=await runChannelManagerInitialSync({connectionId:c.id,providerImport:{config,snapshot:input.snapshot}});
 if(result.status!=='failed'&&result.run?.id){
   const current=await getChannelManagerConnectionStatus(c.id);
   requireOk(current&&current.providerAccountRef===placeholder.providerAccountRef&&current.metadata.cm02ExternalObjectId===external,'binding_mismatch');
   const fresh=await resolveChannelManagerConnectionScope(current);
   requireOk(fresh.accountId===property.accountId&&fresh.propertyId===property.id&&fresh.propertySetupId===setupId,'account_scope_mismatch');
   const {data,error}=await supabase.from('booking_channel_manager_connections').update({metadata:{...current.metadata,cm02ReviewedRunId:result.run.id,cm02ReviewedScope:reviewScope(current,property.accountId,property.id)}})
     .eq('id',c.id).eq('property_setup_id',setupId).eq('updated_at',current.updatedAt).select('id').maybeSingle();
   requireOk(!error&&data?.id===c.id,'review_evidence_save_failed');
 }
 return {status:result.status,counters:result.counters,runId:result.run?.id??null,connectionId:c.id};
}
/** A selected external source is not ready merely because the owner checked a
 * box. Require actual successful import records and resolved canonical scope.
 * Existing operational readiness still independently gates legal/guest runtime. */
export async function hasReviewedRentalImports(accountId:string,propertyId:string,draft:RentalConnectionDraft):Promise<boolean>{
 try{
   const sources=selectedImportSources(draft);
   if(!sources.length)return draft.channels.includes('direct');
   const setupId=await existingSetup(propertyId,accountId);if(!setupId)return false;
   const connections=await listChannelManagerConnections(setupId);
   for(const source of sources){
     const matches=connections.filter(c=>c.metadata.cm02SourceId===source);
     if(matches.length!==1)return false;
     const c=matches[0];
     if(!c.providerAccountRef||typeof c.metadata.cm02ExternalObjectId!=='string'||!c.lastSuccessAt)return false;
     const scope=await resolveChannelManagerConnectionScope(c);
     if(scope.accountId!==accountId||scope.propertyId!==propertyId||scope.propertySetupId!==setupId)return false;
     const runs=await listChannelImportRuns(c.id);
     const last = runs[0];
     // Read initial history separately so frequent refreshes cannot evict the reviewed run.
     const [initial] = await listChannelImportRuns(c.id, 'initial_sync');
     const clean = (run: typeof last) => ['completed','completed_with_warnings'].includes(run.status)
       && run.errors.length === 0 && run.warnings.every(w => w && typeof w === 'object'
         && (w as {type?:string}).type === 'booking_missing_in_cm');
     if (!last || !initial || initial.id !== c.metadata.cm02ReviewedRunId
       || c.metadata.cm02ReviewedScope !== reviewScope(c, accountId, propertyId)
       || !clean(initial) || !clean(last)
       || initial.importedObjectsCount < 1 || initial.importedCalendarDaysCount < 1 || initial.importedPricesCount < 1) return false;
     const initialScope = (c.metadata.cm02OfflineInitial as { scope?: unknown } | undefined)?.scope;
     if (last.id !== initial.id && (last.importType !== 'incremental_sync'
       || typeof initialScope !== 'string' || last.metadata.offlineRevisionScope !== initialScope)) return false;
     const conflicts=await getChannelImportConflicts(c.id);
     if(conflicts.some(x=>x.type!=='booking_missing_in_cm'))return false;
   }
   return true;
 }catch{return false;}
}
