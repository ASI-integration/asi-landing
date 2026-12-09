/** Read-only, source-aware comparison and offline handoff protocol.
 * No provider transport, no publication, no automatic booking merge. */
import { createHash } from 'node:crypto';
import type { Cm02Source } from './channel-manager-provider-import';
import type { ChannelLiveInitialSnapshot } from './channel-manager-live-core';
export type SourceObservation = {
  source:Cm02Source; connectionId:string; accountId:string; propertySetupId:string;
  snapshot:ChannelLiveInitialSnapshot;
};
export type Comparison = {
  accountId:string; propertySetupId:string; digest:string;
  days:{date:string;availability:'available'|'blocked'|'booked'|'unknown';rates:Record<string,number|null>}[];
  blockers:string[];
};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function requireCondition(ok:unknown,code:string):asserts ok {if(!ok)throw new Error(code);}

/** All selected sources must provide an explicit observation for the horizon.
 * A missing calendar is unknown, never available. Rates are per source:
 * channel markups are not conflated with a canonical price. */
export function compareMultichannel(input:{
 accountId:string;propertySetupId:string; expectedSources:readonly Cm02Source[];
 dates:readonly string[]; observations:readonly SourceObservation[];
 expectedRates:Readonly<Record<string,Readonly<Record<string,number>>>>;
}):Comparison {
 const {accountId,propertySetupId}=input;
 requireCondition(accountId&&propertySetupId&&input.dates.length&&input.expectedSources.length,'scope_required');
 requireCondition(new Set(input.dates).size===input.dates.length&&new Set(input.expectedSources).size===input.expectedSources.length,'duplicate_scope');
 for(const day of input.dates) requireCondition(/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day,'invalid_day');
 const sources=[...input.expectedSources].sort();
 const blockers:string[]=[];
 const map=new Map<Cm02Source,SourceObservation>();
 const connections=new Set<string>();
 for(const o of input.observations){
   requireCondition(o.accountId===accountId&&o.propertySetupId===propertySetupId&&sources.includes(o.source),'account_scope_mismatch');
   requireCondition(!map.has(o.source)&&!connections.has(o.connectionId)&&o.connectionId,'duplicate_source');
   requireCondition(o.snapshot.properties.length===1&&o.snapshot.properties[0].propertySetupId===propertySetupId&&o.snapshot.properties[0].externalObjectId.startsWith(o.source+':'),'account_scope_mismatch');
   const object=o.snapshot.properties[0].externalObjectId;
   requireCondition(o.snapshot.bookings.every(b=>b.externalObjectId===object&&b.externalBookingId.startsWith(o.source+':'))&&[...o.snapshot.calendar,...o.snapshot.pricing].every(d=>d.externalObjectId===object),'account_scope_mismatch');
   map.set(o.source,o);connections.add(o.connectionId);
 }
 for(const source of sources)if(!map.has(source))blockers.push('missing_source:'+source);
 const days=[...input.dates].sort().map(date=>{
   const states:string[]=[];const rates:Record<string,number|null>={};
   const active:string[]=[];
   for(const source of sources){
     const s=map.get(source)?.snapshot;
     const calendarRows=s?.calendar.filter(d=>d.date===date)??[];
     if(calendarRows.length>1)blockers.push('duplicate_calendar:'+source+':'+date);
     const day=calendarRows.length===1?calendarRows[0]:undefined;
     const booked=s?.bookings.filter(b=>b.status!=='cancelled'&&b.checkInDate&&b.checkOutDate&&b.checkInDate<=date&&date<b.checkOutDate)??[];
     if(booked.length)active.push(...booked.map(b=>b.externalBookingId));
     const state=booked.length?'booked':day?.availabilityStatus??'unknown';
     states.push(state);
     if(!day||day.availabilityStatus==='unknown'||state==='unknown')blockers.push('unknown_availability:'+source+':'+date);
     if(booked.length&&day?.availabilityStatus==='available')blockers.push('booking_calendar_drift:'+source+':'+date);
     const priceRows=s?.pricing.filter(p=>p.date===date)??[];
     if(priceRows.length>1)blockers.push('duplicate_rate:'+source+':'+date);
     const rate=priceRows.length===1?priceRows[0]:undefined;
     rates[source]=rate?.currency==='RUB'&&typeof rate.priceAmount==='number'&&Number.isFinite(rate.priceAmount)?rate.priceAmount:null;
     const expected=input.expectedRates[source]?.[date];
     if(rates[source]===null||typeof expected!=='number'||rates[source]!==expected)blockers.push('rate_drift:'+source+':'+date);
   }
   if(active.length>1)blockers.push('possible_duplicate_or_overlap:'+date);
   const availability=states.includes('booked')?'booked':states.includes('blocked')?'blocked':states.every(x=>x==='available')?'available':'unknown';
   if((availability==='booked'||availability==='blocked')&&states.includes('available'))blockers.push('availability_drift:'+date);
   return {date,availability,rates} as Comparison['days'][number];
 });
 const sorted=[...new Set(blockers)].sort();
 const digest=hash({accountId,propertySetupId,sources,days,blockers:sorted,observations:[...map.values()].sort((a,b)=>a.source.localeCompare(b.source))});
 return {accountId,propertySetupId,digest,days,blockers:sorted};
}

export type WriterPhase='external_only'|'frozen'|'asi_only'|'rollback_frozen';
export type WriterState=Readonly<{accountId:string;propertySetupId:string;phase:WriterPhase;revision:number;acceptedDigest:string|null}>;
export function beginWriterHandoff(accountId:string,propertySetupId:string):WriterState{
 requireCondition(accountId&&propertySetupId,'scope_required');
 return Object.freeze({accountId,propertySetupId,phase:'external_only',revision:0,acceptedDigest:null});
}
export type WriterAction=
 |{kind:'accept';comparison:Comparison;ownerApproved:true}
 |{kind:'freeze';externalWriteDisabled:true;externalQueueDrained:true;receipt:string}
 |{kind:'admit_asi';comparison:Comparison;ownerApproved:true;externalStillDisabled:true;liveAdmission:true}
 |{kind:'freeze_asi';asiWriteDisabled:true;asiQueueDrained:true;receipt:string}
 |{kind:'restore_external';asiStillDisabled:true;ownerApproved:true;receipt:string};
/** Pure transition; caller must persist with CAS before executing any action.
 * Evidence is from a trusted verifier, never request metadata. This is a
 * synthetic protocol, not a live-write grant or actual provider attestation. */
export function transitionWriter(s:WriterState,expectedRevision:number,a:WriterAction):WriterState{
 requireCondition(s.revision===expectedRevision,'stale_revision');
 let phase=s.phase,digest=s.acceptedDigest;
 function clean(c:Comparison){
   requireCondition(c.accountId===s.accountId&&c.propertySetupId===s.propertySetupId,'account_scope_mismatch');
   requireCondition(c.blockers.length===0&&/^[a-f0-9]{64}$/.test(c.digest),'reconciliation_required');
 }
 switch(a.kind){
  case 'accept':
   requireCondition(phase==='external_only'&&a.ownerApproved===true,'invalid_transition');clean(a.comparison);digest=a.comparison.digest;break;
  case 'freeze':
   requireCondition(phase==='external_only'&&digest&&a.externalWriteDisabled===true&&a.externalQueueDrained===true&&a.receipt.trim(),'external_fence_required');phase='frozen';break;
  case 'admit_asi':
   requireCondition(phase==='frozen'&&a.ownerApproved===true&&a.externalStillDisabled===true&&a.liveAdmission===true,'admission_required');clean(a.comparison);
   requireCondition(a.comparison.digest===digest,'reconciliation_changed');phase='asi_only';break;
  case 'freeze_asi':
   requireCondition(phase==='asi_only'&&a.asiWriteDisabled===true&&a.asiQueueDrained===true&&a.receipt.trim(),'asi_fence_required');phase='rollback_frozen';break;
  case 'restore_external':
   requireCondition((phase==='rollback_frozen'||phase==='frozen')&&a.asiStillDisabled===true&&a.ownerApproved===true&&a.receipt.trim(),'rollback_fence_required');phase='external_only';digest=null;break;
 }
 return Object.freeze({...s,phase,revision:s.revision+1,acceptedDigest:digest});
}
export function simulatedWriter(s:WriterState):'external'|'asi'|'none'{
 return s.phase==='external_only'?'external':s.phase==='asi_only'?'asi':'none';
}
