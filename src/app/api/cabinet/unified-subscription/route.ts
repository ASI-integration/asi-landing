import {getYooKassaCredentials} from '@/lib/payments/yookassa-env';
import { NextResponse } from 'next/server';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { getIsRuHost } from '@/lib/getIsRuHost';
import { supabase } from '@/lib/supabase';
import { hasCurrentRuLegalAcceptance } from '@/lib/ru-legal';
import { createSupabaseRuCommercialPilotStore } from '@/lib/ru-commercial-pilot/repository';
import { isPilotReportForState } from '@/lib/ru-commercial-pilot/lifecycle';
import { readRuUnifiedTariff } from '@/lib/ru-commercial-pilot/unified-tariff';
import { RU_UNIFIED_PLAN_CODE } from '@/lib/ru-commercial-pilot/unified-plan';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const fail=(code:string,status:number)=>NextResponse.json({ok:false,code},{status});
async function owner(){
 if(!await getIsRuHost())return null;
 const auth=await requireCabinetSession();
 if('error' in auth)return null;
 // Only owner membership can prepare a commercial order.
 const {data,error}=await supabase.from('account_members').select('account_id')
   .eq('user_id',auth.session.userId).eq('role','owner').order('created_at',{ascending:true}).limit(1).maybeSingle();
 if(error)throw new Error('membership_unavailable');
 return typeof data?.account_id==='string'?data.account_id:null;
}
async function portfolio(accountId:string){
 const {data,error}=await supabase.from('properties').select('id,name').eq('account_id',accountId).order('id');
 if(error)throw new Error('properties_unavailable');
 const eligible=[];
 const store=createSupabaseRuCommercialPilotStore();
 for(const p of data??[]){
   const state=await store.get(accountId,String(p.id));
   if(state&&state.accountId===accountId&&state.propertyId===String(p.id)
     &&['report_ready','continued'].includes(state.status)&&isPilotReportForState(state,state.report))
     eligible.push({id:String(p.id),name:String(p.name??''),report:state.report});
 }
 return eligible;
}
export async function GET(){
 try{
   const account=await owner();if(!account)return fail('owner_required',403);
   const properties=await portfolio(account);
   const {data,error}=await supabase.from('ru_asi_subscription_orders')
      .select('id,property_ids,status,amount_minor,period_days,starts_at,ends_at').eq('account_id',account).order('starts_at',{ascending:false}).limit(100);
   if(error)throw new Error('orders_unavailable');
   return NextResponse.json({ok:true,planCode:RU_UNIFIED_PLAN_CODE,tariff:readRuUnifiedTariff(),properties,orders:data??[],paymentEnabled:false});
 }catch{return fail('subscription_unavailable',503);}
}
export async function POST(req:Request){
 try{
   const account=await owner();if(!account)return fail('owner_required',403);
   if(!await hasCurrentRuLegalAcceptance(account))return fail('legal_acceptance_required',428);
   const body=await req.json().catch(()=>null);
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='propertyIds')
     ||!Array.isArray(body.propertyIds)||body.propertyIds.length<1||body.propertyIds.length>100
     ||body.propertyIds.some((id:unknown)=>typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
     ||new Set(body.propertyIds).size!==body.propertyIds.length)return fail('invalid_portfolio',400);
   const tariff=readRuUnifiedTariff();if(!tariff)return fail('tariff_not_configured',409);
   const eligible=new Set((await portfolio(account)).map(p=>p.id));
   if(body.propertyIds.some((id:string)=>!eligible.has(id)))return fail('report_or_scope_required',409);
   const {data,error}=await supabase.rpc('ru_asi_prepare_unified_order',{
     p_account_id:account,p_property_ids:body.propertyIds,p_amount_minor:tariff.amountMinor,p_period_days:tariff.periodDays,p_merchant_ref:getYooKassaCredentials()?.shopId??null,
   });
   if(error||typeof data!=='string')return fail('order_not_prepared',409);
   return NextResponse.json({ok:true,orderId:data,status:'pending',paymentEnabled:false,tariff});
 }catch{return fail('subscription_unavailable',503);}
}
