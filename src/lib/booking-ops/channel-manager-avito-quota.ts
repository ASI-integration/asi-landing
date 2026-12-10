import {supabase} from '@/lib/supabase';
export type AvitoAccountReadQuota={take(accountId:string):Promise<{allowed:boolean;retryAfterMs:number}>};
/** Durable quota for a server-managed adapter; never implicitly used by offline fixtures. */
export function createPostgresAvitoAccountReadQuota():AvitoAccountReadQuota {
 return {async take(accountId){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId))throw Error('avito_quota_account_invalid');
  const {data,error}=await supabase.rpc('booking_cm_take_avito_read_slot_v1',{p_account_id:accountId});
  if(error||!data||typeof data.allowed!=='boolean'||!Number.isSafeInteger(data.retryAfterMs)||data.retryAfterMs<0||data.retryAfterMs>86400000||data.allowed!==(data.retryAfterMs===0))throw Error('avito_quota_policy_unavailable');
  return {allowed:data.allowed,retryAfterMs:data.retryAfterMs};
 }};
}
