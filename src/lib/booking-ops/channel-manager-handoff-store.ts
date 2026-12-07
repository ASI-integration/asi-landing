/** Server-only technical handoff state. No publication transport is enabled.
 * Call only with verified internal evidence, not request payloads. */
import { supabase } from '@/lib/supabase';
import { beginWriterHandoff, transitionWriter, type WriterState, type WriterAction } from './channel-manager-multichannel';

async function cas(state:WriterState,expectedRevision:number):Promise<WriterState>{
 const {data,error}=await supabase.rpc('booking_cm_writer_handoff_cas',{
   p_setup:state.propertySetupId,p_account:state.accountId,p_expected_revision:expectedRevision,
   p_phase:state.phase,p_digest:state.acceptedDigest,
 });
 if(error||data!==true)throw new Error('writer_handoff_cas_rejected');
 return state;
}
export async function initializeWriterHandoff(accountId:string,propertySetupId:string):Promise<WriterState>{
 return cas(beginWriterHandoff(accountId,propertySetupId),-1);
}
export async function persistWriterHandoff(state:WriterState,expectedRevision:number,action:WriterAction):Promise<WriterState>{
 const next=transitionWriter(state,expectedRevision,action);
 return cas(next,expectedRevision);
}
