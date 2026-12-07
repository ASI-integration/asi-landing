import {describe,it,expect,vi,beforeEach} from 'vitest';
const rpc=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase',()=>({supabase:{rpc}}));
import {initializeWriterHandoff,persistWriterHandoff} from '../channel-manager-handoff-store';
beforeEach(()=>rpc.mockReset());
describe('CM-03 durable technical handoff boundary',()=>{
 it('persists initial and next revisions; refuses stale or unauthorized writes',async()=>{
   rpc.mockResolvedValueOnce({data:true,error:null}).mockResolvedValueOnce({data:true,error:null}).mockResolvedValueOnce({data:false,error:null});
   const state=await initializeWriterHandoff('account','property');
   expect(rpc).toHaveBeenLastCalledWith('booking_cm_writer_handoff_cas',{p_setup:'property',p_account:'account',p_expected_revision:-1,p_phase:'external_only',p_digest:null});
   const action={kind:'accept' as const,ownerApproved:true as const,comparison:{accountId:'account',propertySetupId:'property',digest:'a'.repeat(64),days:[],blockers:[]}};
   const accepted=await persistWriterHandoff(state,0,action);
   expect(accepted.revision).toBe(1);
   await expect(persistWriterHandoff(state,0,action)).rejects.toThrow('writer_handoff_cas_rejected');
   await expect(persistWriterHandoff(accepted,1,{kind:'freeze',externalWriteDisabled:true,externalQueueDrained:true,receipt:''})).rejects.toThrow('external_fence_required');
   expect(rpc).toHaveBeenCalledTimes(3);
 });
});
