import {describe,it,expect} from 'vitest';
import {compareMultichannel,beginWriterHandoff,transitionWriter,simulatedWriter,type SourceObservation} from '../channel-manager-multichannel';
import {normalizeCm02Export,type Cm02Source} from '../channel-manager-provider-import';
const sources=['avito','sutochno','yandex_travel'] as const;
const date='2026-12-10',accountId='owner-A',propertySetupId='flat-A';
function observation(source:Cm02Source,availability='available',rate=5000,booking=false):SourceObservation{
 const connectionId='conn-'+source;
 return {source,connectionId,accountId,propertySetupId,snapshot:normalizeCm02Export({
   source,accountId,connectionId,providerAccountRef:'owner-'+source,mappings:[{externalObjectId:'same-id',propertySetupId}],access:{kind:'normalized_export'},
 },{format:'asi-normalized-export-v1',source,providerAccountRef:'owner-'+source,
 objects:[{externalObjectId:'same-id',status:'active'}],
 bookings:booking?[{externalObjectId:'same-id',externalBookingId:'same-booking',checkInDate:date,checkOutDate:'2026-12-11',status:'confirmed'}]:[],
 calendar:[{externalObjectId:'same-id',date,availabilityStatus:availability}],
 pricing:[{externalObjectId:'same-id',date,priceMinor:rate*100,currency:'RUB'}]})};
}
function comparison(observations=sources.map(s=>observation(s)),rates:Record<string,Record<string,number>>=Object.fromEntries(sources.map(s=>[s,{[date]:5000}]))){
 return compareMultichannel({accountId,propertySetupId,expectedSources:sources,dates:[date],observations,expectedRates:rates});
}
describe('CM-03 independent source comparison',()=>{
 it('three OTA on one flat, different connection and external namespace',()=>{
   const obs=sources.map(s=>observation(s));const c=comparison(obs);
   expect(new Set(obs.map(x=>x.connectionId)).size).toBe(3);
   expect(new Set(obs.map(x=>x.snapshot.properties[0].externalObjectId)).size).toBe(3);
   expect(c.blockers).toEqual([]);expect(c.days[0].availability).toBe('available');
 });
 it('never opens inventory when another source has a booking',()=>{
   const c=comparison([observation('avito','booked',5000,true),observation('sutochno'),observation('yandex_travel')]);
   expect(c.days[0].availability).toBe('booked');expect(c.blockers).toContain('availability_drift:'+date);
 });
 it('reports cross-source overlaps without matching same raw ID',()=>{
   const c=comparison(sources.map(s=>observation(s,'booked',5000,true)));
   expect(c.blockers).toContain('possible_duplicate_or_overlap:'+date);
 });
 it('missing data remains unknown, no invented price',()=>{
   const c=comparison([observation('avito'),observation('sutochno')]);
   expect(c.days[0].availability).toBe('unknown');expect(c.days[0].rates.yandex_travel).toBeNull();
   expect(c.blockers).toContain('missing_source:yandex_travel');
 });
 it('different approved channel rates are independent',()=>{
   const c=comparison([observation('avito','available',5100),observation('sutochno'),observation('yandex_travel')],{avito:{[date]:5100},sutochno:{[date]:5000},yandex_travel:{[date]:5000}});
   expect(c.blockers).toEqual([]);expect(c.days[0].rates.avito).toBe(5100);
   expect(comparison([observation('avito','available',5100),observation('sutochno'),observation('yandex_travel')]).blockers).toContain('rate_drift:avito:'+date);
 });
 it('rejects foreign tenant, wrong property and reused connection',()=>{
   const obs=sources.map(s=>observation(s));
   expect(()=>comparison([{...obs[0],accountId:'foreign'},...obs.slice(1)])).toThrow('account_scope_mismatch');
   expect(()=>comparison([{...obs[0],propertySetupId:'foreign'},...obs.slice(1)])).toThrow('account_scope_mismatch');
   expect(()=>comparison([{...obs[0],connectionId:obs[1].connectionId},...obs.slice(1)])).toThrow('duplicate_source');
 });
 it('single writer protocol requires clean comparison, fence and separate admission, rollback fences ASI first',()=>{
   const c=comparison();let state=beginWriterHandoff(accountId,propertySetupId);
   expect(simulatedWriter(state)).toBe('external');
   expect(()=>transitionWriter(state,0,{kind:'freeze',externalWriteDisabled:true,externalQueueDrained:true,receipt:'fixture'})).toThrow('external_fence_required');
   expect(()=>transitionWriter(state,0,{kind:'accept',comparison:comparison([]),ownerApproved:true})).toThrow('reconciliation_required');
   state=transitionWriter(state,0,{kind:'accept',comparison:c,ownerApproved:true});
   expect(()=>transitionWriter(state,0,{kind:'freeze',externalWriteDisabled:true,externalQueueDrained:true,receipt:'fixture'})).toThrow('stale_revision');
   state=transitionWriter(state,1,{kind:'freeze',externalWriteDisabled:true,externalQueueDrained:true,receipt:'fixture'});
   expect(simulatedWriter(state)).toBe('none');
   expect(()=>transitionWriter(state,2,{kind:'admit_asi',comparison:{...c,digest:'a'.repeat(64)},ownerApproved:true,externalStillDisabled:true,liveAdmission:true})).toThrow('reconciliation_changed');
   state=transitionWriter(state,2,{kind:'admit_asi',comparison:c,ownerApproved:true,externalStillDisabled:true,liveAdmission:true});
   expect(simulatedWriter(state)).toBe('asi');
   expect(()=>transitionWriter(state,3,{kind:'restore_external',asiStillDisabled:true,ownerApproved:true,receipt:'fixture'})).toThrow('rollback_fence_required');
   state=transitionWriter(state,3,{kind:'freeze_asi',asiWriteDisabled:true,asiQueueDrained:true,receipt:'fixture'});
   expect(simulatedWriter(state)).toBe('none');
   state=transitionWriter(state,4,{kind:'restore_external',asiStillDisabled:true,ownerApproved:true,receipt:'fixture'});
   expect(simulatedWriter(state)).toBe('external');
 });
});

it('rejects duplicate calendar and pricing observations before writer handoff',()=>{
 const obs=sources.map(s=>observation(s));const first=obs[0].snapshot;
 first.calendar.push({...first.calendar[0],availabilityStatus:'blocked'});
 first.pricing.push({...first.pricing[0],priceAmount:7000});
 const c=comparison(obs);expect(c.blockers).toContain('duplicate_calendar:avito:'+date);expect(c.blockers).toContain('duplicate_rate:avito:'+date);
 expect(c.days[0].availability).toBe('unknown');expect(c.days[0].rates.avito).toBeNull();
 expect(()=>transitionWriter(beginWriterHandoff(accountId,propertySetupId),0,{kind:'accept',comparison:c,ownerApproved:true})).toThrow('reconciliation_required');
});

it('blocks handoff when a booking masks unknown calendar evidence',()=>{
 const c=comparison([observation('avito','unknown',5000,true),observation('sutochno','blocked'),observation('yandex_travel','blocked')]);
 expect(c.blockers).toContain('unknown_availability:avito:'+date);
});
