import {loadDraft,readConnection} from './service';
import {connectionPropertyId} from './identity';
import {hasReviewedRentalImports} from './reviewed-import';
import {beginSetup,deriveReady,startPilot,completePilot,generatePilotReport,decidePilotContinuation,createSupabaseRuCommercialPilotStore,supabaseOwnsProperty,supabaseReadinessProbe,supabasePilotMetrics} from '@/lib/ru-commercial-pilot';
import {hasUnifiedSubscriptionEntitlement} from '@/lib/ru-commercial-pilot/unified-subscription';
export const OWNER_PILOT_ACTIONS=['start_pilot','generate_report','continue_pilot'] as const;
export type OwnerPilotAction=typeof OWNER_PILOT_ACTIONS[number];
export async function runOwnerPilotAction(accountId:string,slot:string|undefined,action:OwnerPilotAction){
 const draft=await loadDraft(accountId,slot);
 const propertyId=connectionPropertyId(accountId,slot);
 if(draft.step!==3||!await supabaseOwnsProperty(accountId,propertyId))throw new Error('property_scope_required');
 const deps={store:createSupabaseRuCommercialPilotStore(),ownsProperty:supabaseOwnsProperty,
   isReadinessSatisfied:async(a:string,p:string)=>await supabaseReadinessProbe(a,p)&&await hasReviewedRentalImports(a,p,draft),
   readPilotMetrics:supabasePilotMetrics,hasContinuationEntitlement:hasUnifiedSubscriptionEntitlement};
 let result;
 if(action==='start_pilot'){
   result=await beginSetup(deps,accountId,propertyId);
   if(result.ok)result=await deriveReady(deps,accountId,propertyId);
   if(result.ok)result=await startPilot(deps,accountId,propertyId);
 }else if(action==='generate_report'){
   const current=await deps.store.get(accountId,propertyId);
   result=current?.status==='pilot_active'?await completePilot(deps,accountId,propertyId):{ok:true as const};
   if(result.ok)result=await generatePilotReport(deps,accountId,propertyId);
 }else result=await decidePilotContinuation(deps,accountId,propertyId,'continued');
 if(!result.ok)throw new Error('pilot_transition_blocked');
 return readConnection(accountId,slot);
}
