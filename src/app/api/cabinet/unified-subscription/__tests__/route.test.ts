import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
const f=vi.hoisted(()=>({account:'10000000-0000-4000-8000-000000000001',role:'owner',host:true,legal:true,loggedIn:true,
  properties:[] as {id:string;name:string;account_id:string}[],states:new Map<string,any>(),orders:[] as Record<string,unknown>[],rpc:vi.fn()}));
vi.mock('@/lib/getIsRuHost',()=>({getIsRuHost:async()=>f.host}));
vi.mock('@/lib/cabinet/api-auth',()=>({requireCabinetSession:async()=>f.loggedIn?{session:{userId:'owner'}}:{error:{}}}));
vi.mock('@/lib/ru-legal',()=>({hasCurrentRuLegalAcceptance:async()=>f.legal}));
vi.mock('@/lib/ru-commercial-pilot/repository',()=>({createSupabaseRuCommercialPilotStore:()=>({get:async(a:string,p:string)=>f.states.get(a+'|'+p)??null})}));
vi.mock('@/lib/supabase',()=>({supabase:{rpc:f.rpc,from(table:string){
  const filters:Record<string,unknown>={};
  const q:any={select:()=>q,eq:(k:string,v:unknown)=>{filters[k]=v;return q;},order:()=>q,limit:()=>q,
   maybeSingle:async()=>({data:table==='account_members'&&filters.user_id==='owner'&&filters.role===f.role?{account_id:f.account}:null,error:null}),
   then:(resolve:(v:unknown)=>unknown)=>Promise.resolve(resolve({data:(table==='properties'?f.properties:f.orders).filter(r=>Object.entries(filters).every(([k,v])=>(r as Record<string,unknown>)[k]===v)),error:null}))};
  return q;
}}}));
import {GET,POST} from '../route';
import {emptyTimestamps} from '@/lib/ru-commercial-pilot/lifecycle';
const a='20000000-0000-4000-8000-000000000001',b='20000000-0000-4000-8000-000000000002',foreign='20000000-0000-4000-8000-000000000003';
const post=(body:unknown)=>POST(new Request('http://localhost/api/cabinet/unified-subscription',{method:'POST',body:JSON.stringify(body)}));
function reportState(p:string,status='report_ready'){
 const start=new Date('2026-11-01T10:00:00Z'),end=new Date('2026-11-15T10:00:00Z'),generated=new Date('2026-11-15T10:01:00Z');
 return {accountId:f.account,propertyId:p,status,timestamps:{...emptyTimestamps(),readyAt:start,pilotStartedAt:start,pilotEndsAt:end,pilotCompletedAt:end,reportReadyAt:generated},
  report:{version:1,accountId:f.account,propertyId:p,windowStart:start.toISOString(),windowEnd:end.toISOString(),generatedAt:generated.toISOString(),coverage:'canonical_records_created_during_pilot',metrics:{bookingRecordsCreated:1,guestConversationsCreated:1,guestUserTurns:1,guestAssistantTurns:1,guestOperatorTurns:0}}};
}
beforeEach(()=>{
 Object.assign(f,{role:'owner',host:true,legal:true,loggedIn:true});
 f.properties=[{id:a,name:'A',account_id:f.account},{id:b,name:'B',account_id:f.account},{id:foreign,name:'Foreign',account_id:'foreign'}];
 f.states.clear();f.states.set(f.account+'|'+a,reportState(a));f.states.set(f.account+'|'+b,reportState(b));
 f.orders=[];f.rpc.mockReset().mockResolvedValue({data:'order-local',error:null});
 vi.stubEnv('ASI_RU_UNIFIED_AMOUNT_MINOR','123456');vi.stubEnv('ASI_RU_UNIFIED_PERIOD_DAYS','30');
});
afterEach(()=>vi.unstubAllEnvs());
describe('LAUNCH-01 owner unified order API',()=>{
 it('lists only owned valid reports and never returns provider payment IDs',async()=>{
   f.orders=[{id:'one',account_id:f.account,status:'pending'},{id:'two',account_id:'foreign',status:'paid'}];
   const r=await GET();expect(r.status).toBe(200);const j=await r.json();
   expect(j.properties.map((p:any)=>p.id)).toEqual([a,b]);expect(j.orders.map((o:any)=>o.id)).toEqual(['one']);
   expect(j.paymentEnabled).toBe(false);expect(j.tariff).toMatchObject({amountMinor:123456,periodDays:30});
 });
 it('prepares exact selected portfolio from server tariff without payment',async()=>{
   const r=await post({propertyIds:[a,b]});expect(r.status).toBe(200);
   expect(await r.json()).toMatchObject({status:'pending',paymentEnabled:false,orderId:'order-local'});
   expect(f.rpc).toHaveBeenCalledWith('ru_asi_prepare_unified_order',{p_account_id:f.account,p_property_ids:[a,b],p_amount_minor:123456,p_period_days:30,p_merchant_ref:null});
 });
 it('denies foreign, stopped, invalid report and duplicate properties',async()=>{
   expect((await post({propertyIds:[foreign]})).status).toBe(409);
   f.states.set(f.account+'|'+b,reportState(b,'stopped'));expect((await post({propertyIds:[b]})).status).toBe(409);
   f.states.set(f.account+'|'+b,{...reportState(b),report:null});expect((await post({propertyIds:[b]})).status).toBe(409);
   expect((await post({propertyIds:[a,a]})).status).toBe(400);expect(f.rpc).not.toHaveBeenCalled();
 });
 it('rejects spoofed pricing, account, paid status and provider payment ID',async()=>{
   for(const extra of [{amountMinor:1},{accountId:'foreign'},{status:'paid'},{providerPaymentId:'fake'}])
     expect((await post({propertyIds:[a],...extra})).status).toBe(400);
   expect(f.rpc).not.toHaveBeenCalled();
 });
 it('requires owner role, RU host, current legal acceptance and configured tariff',async()=>{
   f.role='manager';expect((await post({propertyIds:[a]})).status).toBe(403);
   f.role='owner';f.host=false;expect((await post({propertyIds:[a]})).status).toBe(403);
   f.host=true;f.loggedIn=false;expect((await post({propertyIds:[a]})).status).toBe(403);
   f.loggedIn=true;f.legal=false;expect((await post({propertyIds:[a]})).status).toBe(428);
   f.legal=true;vi.stubEnv('ASI_RU_UNIFIED_AMOUNT_MINOR','');expect((await post({propertyIds:[a]})).status).toBe(409);
   expect(f.rpc).not.toHaveBeenCalled();
 });
 it('does not report success when the database rejects an order',async()=>{
   f.rpc.mockResolvedValue({data:null,error:null});expect((await post({propertyIds:[a]})).status).toBe(409);
 });
});
