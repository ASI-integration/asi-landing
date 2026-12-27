import {getYooKassaCredentials} from '@/lib/payments/yookassa-env';
import { NextResponse } from 'next/server';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { getIsRuHost } from '@/lib/getIsRuHost';
import { supabase } from '@/lib/supabase';
import { hasCurrentRuLegalAcceptance } from '@/lib/ru-legal';
import { firstOwnerAccount, listOwnerProperties, readOwnerPilot, requireOwnerProperty } from '@/lib/cabinet/owner-scope';
import { readRuUnifiedTariff } from '@/lib/ru-commercial-pilot/unified-tariff';
import { RU_UNIFIED_PLAN_CODE } from '@/lib/ru-commercial-pilot/unified-plan';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const fail=(code:string,status:number)=>NextResponse.json({ok:false,code},{status});
async function owner(){
 if(!await getIsRuHost())return null;
 const auth=await requireCabinetSession();
 if('error' in auth)return null;
 const actor=auth.session.userId;
 const account=await firstOwnerAccount(actor);
 return account ? { account, actor } : null;
}

type Owner = { account: string; actor: string };

async function portfolio({ account, actor }: Owner) {
  const assigned = await listOwnerProperties(actor, account);
  const eligible = [];
  for (const p of assigned) {
    const pilot = await readOwnerPilot(actor, account, p.propertyId);
    if (pilot?.report && ['report_ready', 'continued'].includes(pilot.status)) {
      eligible.push({ id: p.propertyId, name: p.name, report: pilot.report });
    }
  }
  return { assigned, eligible };
}

export async function GET() {
  try {
    const scope = await owner();
    if (!scope) return fail('owner_required', 403);
    const { assigned, eligible } = await portfolio(scope);
    const { data, error } = await supabase.from('ru_asi_subscription_orders')
      .select('id,property_ids,status,amount_minor,period_days,starts_at,ends_at')
      .eq('account_id', scope.account).order('starts_at', { ascending: false }).limit(100);
    if (error) throw new Error('orders_unavailable');
    const allowed = new Set(assigned.map(p => p.propertyId));
    const orders = (data ?? []).filter(o => Array.isArray(o.property_ids) && o.property_ids.length > 0 &&
      o.property_ids.every((id: string) => allowed.has(id)));
    const disclosed = new Set([...eligible.map(p => p.id), ...orders.flatMap(o => o.property_ids as string[])]);
    for (const id of disclosed) await requireOwnerProperty(scope.actor, scope.account, id);
    return NextResponse.json({
      ok: true, planCode: RU_UNIFIED_PLAN_CODE, tariff: readRuUnifiedTariff(),
      properties: eligible, orders, paymentEnabled: false,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch { return fail('subscription_unavailable', 503); }
}
export async function POST(req:Request){
 try{
   const scope=await owner();if(!scope)return fail('owner_required',403);
   const {account}=scope;
   if(!await hasCurrentRuLegalAcceptance(account))return fail('legal_acceptance_required',428);
   const body=await req.json().catch(()=>null);
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='propertyIds')
     ||!Array.isArray(body.propertyIds)||body.propertyIds.length<1||body.propertyIds.length>100
     ||body.propertyIds.some((id:unknown)=>typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
     ||new Set(body.propertyIds).size!==body.propertyIds.length)return fail('invalid_portfolio',400);
   const tariff=readRuUnifiedTariff();if(!tariff)return fail('tariff_not_configured',409);
   const eligible=new Set((await portfolio(scope)).eligible.map(p=>p.id));
   if(body.propertyIds.some((id:string)=>!eligible.has(id)))return fail('report_or_scope_required',409);
   const {data,error}=await supabase.rpc('ru_asi_prepare_unified_order',{
     p_account_id:account,p_property_ids:body.propertyIds,p_amount_minor:tariff.amountMinor,p_period_days:tariff.periodDays,p_merchant_ref:getYooKassaCredentials()?.shopId??null,
   });
   if(error||typeof data!=='string')return fail('order_not_prepared',409);
   return NextResponse.json({ok:true,orderId:data,status:'pending',paymentEnabled:false,tariff});
 }catch{return fail('subscription_unavailable',503);}
}
