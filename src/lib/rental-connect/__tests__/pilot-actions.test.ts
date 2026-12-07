import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
import {createMemoryRuCommercialPilotStore} from '@/lib/ru-commercial-pilot/memory-store';
const f=vi.hoisted(()=>({store:null as any,ready:false,imports:false,paid:new Set<string>(),claim:vi.fn(),account:'owner-A'}));
vi.mock('../service',()=>({
 loadDraft:async()=>({step:3}),
 readConnection:async(account:string,slot?:string)=>{
   const pilot=await f.store.get(account,slot??'first');
   return {pilotStatus:pilot?.status??null,pilotEndsAt:pilot?.timestamps.pilotEndsAt?.toISOString()??null,report:pilot?.report??null};
 },
}));
vi.mock('../identity',()=>({connectionPropertyId:(_account:string,slot?:string)=>slot??'first'}));
vi.mock('../reviewed-import',()=>({hasReviewedRentalImports:async()=>f.imports}));
vi.mock('@/lib/ru-commercial-pilot/repository',()=>({
 createSupabaseRuCommercialPilotStore:()=>f.store,
 supabaseOwnsProperty:async(a:string,p:string)=>a===f.account&&['first','second','third'].includes(p),
 supabaseReadinessProbe:async()=>f.ready,
 supabasePilotMetrics:async()=>({bookingRecordsCreated:2,guestConversationsCreated:1,guestUserTurns:4,guestAssistantTurns:3,guestOperatorTurns:0}),
}));
vi.mock('@/lib/ru-commercial-pilot/entitlement',()=>({claimStandardPilotEntitlement:f.claim}));
vi.mock('@/lib/ru-commercial-pilot/unified-subscription',()=>({hasUnifiedSubscriptionEntitlement:async(a:string,p:string)=>a===f.account&&f.paid.has(p)}));
import {runOwnerPilotAction} from '../pilot-actions';
beforeEach(()=>{
 f.store=createMemoryRuCommercialPilotStore();f.ready=false;f.imports=false;f.paid.clear();
 f.claim.mockReset().mockResolvedValue({ok:true,reused:false});
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
});
afterEach(()=>vi.useRealTimers());
describe('LAUNCH-01 guarded multi-object owner lifecycle',()=>{
 it('starts three objects only after readiness and import, generates real service reports at day 14 and requires paid entitlement',async()=>{
   for(const slot of [undefined,'second','third']){
     await expect(runOwnerPilotAction(f.account,slot,'start_pilot')).rejects.toThrow('pilot_transition_blocked');
     expect((await f.store.get(f.account,slot??'first')).status).toBe('setup');
   }
   expect(f.claim).not.toHaveBeenCalled();
   f.ready=true;await expect(runOwnerPilotAction(f.account,undefined,'start_pilot')).rejects.toThrow('pilot_transition_blocked');
   expect(f.claim).not.toHaveBeenCalled();
   f.imports=true;
   for(const slot of [undefined,'second','third']){
     const result=await runOwnerPilotAction(f.account,slot,'start_pilot');
     expect(result.pilotStatus).toBe('pilot_active');
     expect(result.pilotEndsAt).toBe('2026-12-20T10:00:00.000Z');
   }
   expect(f.claim).toHaveBeenCalledTimes(3);
   await runOwnerPilotAction(f.account,undefined,'start_pilot');expect(f.claim).toHaveBeenCalledTimes(3);
   await expect(runOwnerPilotAction(f.account,'second','generate_report')).rejects.toThrow('pilot_transition_blocked');
   vi.setSystemTime(new Date('2026-12-20T10:00:01Z'));
   for(const slot of [undefined,'second','third']){
     const result=await runOwnerPilotAction(f.account,slot,'generate_report');
     expect(result.pilotStatus).toBe('report_ready');expect(result.report?.propertyId).toBe(slot??'first');
     expect(result.report?.metrics.bookingRecordsCreated).toBe(2);
     await expect(runOwnerPilotAction(f.account,slot,'continue_pilot')).rejects.toThrow('pilot_transition_blocked');
   }
   f.paid.add('first');f.paid.add('second');
   expect((await runOwnerPilotAction(f.account,undefined,'continue_pilot')).pilotStatus).toBe('continued');
   expect((await runOwnerPilotAction(f.account,'second','continue_pilot')).pilotStatus).toBe('continued');
   await expect(runOwnerPilotAction(f.account,'third','continue_pilot')).rejects.toThrow('pilot_transition_blocked');
   await expect(runOwnerPilotAction('foreign','first','start_pilot')).rejects.toThrow('property_scope_required');
 });
});
