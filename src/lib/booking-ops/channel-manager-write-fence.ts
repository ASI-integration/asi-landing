import { AsyncLocalStorage } from 'node:async_hooks';
import { supabase } from '@/lib/supabase';
import type { ChannelManagerCanonicalScope } from './channel-manager-scope';

type Fence={scope:ChannelManagerCanonicalScope;runId:string};
const storage=new AsyncLocalStorage<Fence>();
export const withChannelImportWriteFence=<T>(f:Fence,fn:()=>Promise<T>)=>storage.run(f,fn);
export const currentChannelImportWriteFence=()=>storage.getStore();
/** No fallback after an RPC error. Only unrelated, non-import writes use the old path. */
export async function fencedBookingRecordWrite(id:string,values:Record<string,unknown>,create=false){
 const f=storage.getStore();if(!f)return null;
 return supabase.rpc('booking_cm_write_record_fenced_v1',{p_scope:f.scope,p_run_id:f.runId,p_record_id:id,p_values:values,p_create:create});
}
