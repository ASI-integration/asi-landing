import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';

type Row = Record<string, any>;
const f=vi.hoisted(()=>({
  account:'10000000-0000-4000-8000-000000000001',role:'owner',host:true,legal:true,loggedIn:true,
  actor:'10000000-0000-4000-8000-000000000011', rows:{} as Record<string,Row[]>,
  properties:[] as {id:string;name:string;account_id:string}[],states:new Map<string,any>(),orders:[] as Row[],
  rpc:vi.fn(), unexpected:vi.fn(()=>{ throw Error('unexpected service operation'); }),
  revokeOnRead:false, grantFailure:false, storageFailure:false, reads:[] as string[],
}));
vi.mock('next/headers',()=>({headers:async()=>({get:()=>''})}));
vi.mock('@/lib/auth',()=>({getSession:async()=>({userId:f.loggedIn?f.actor:undefined,email:'test@example.invalid'}),isSessionSecretConfigured:()=>true}));
vi.mock('@/lib/getIsRuHost',()=>({getIsRuHost:async()=>f.host}));
vi.mock('@/lib/cabinet/api-auth',()=>({requireCabinetSession:async()=>f.loggedIn?{session:{userId:f.actor}}:{error:{}}}));
vi.mock('@/lib/ru-legal',()=>({hasCurrentRuLegalAcceptance:async()=>f.legal}));
vi.mock('@/lib/booking-ops/shadow-postgrest-jwt',()=>({shadowPostgrestRequest:f.unexpected}));
vi.mock('@/lib/ru-commercial-pilot/repository',()=>({createSupabaseRuCommercialPilotStore:()=>({
  get:async (account:string,property:string)=>{
    f.reads.push(account+'|'+property);
    if(f.storageFailure) throw Error('pilot unavailable');
    if(f.revokeOnRead) f.rows.property_access_grants=[];
    return f.states.get(account+'|'+property)??null;
  },
})}));
vi.mock('@/lib/supabase',()=>({supabase:{rpc:f.rpc,from(table:string){
  const source=table==='properties'?f.properties:table==='ru_asi_subscription_orders'?f.orders:f.rows[table];
  if(!source) return f.unexpected();
  let rows:Row[]=[...source];
  const sorts:{key:string;direction:number}[]=[];
  let start=0,end=Infinity,keys:string[]=[];
  const project=(row:Row)=>Object.fromEntries(keys.map(key=>[key,row[key]]));
  const result=()=>{
    if(table==='property_access_grants'&&f.grantFailure)return {data:null,count:null,error:{message:'unavailable'}};
    for (const {key,direction} of [...sorts].reverse()) {
      rows.sort((a,b)=>direction*String(a[key]).localeCompare(String(b[key])));
    }
    return {data:rows.slice(start,end).map(project),count:rows.length,error:null};
  };
  const q:any={
    select:(s:string)=>{keys=s.replace(/accounts:account_id\s*\([^)]*\)/,'accounts').split(',').map(k=>k.trim());return q;},
    eq:(k:string,v:unknown)=>{rows=rows.filter(r=>r[k]===v);return q;},
    in:(k:string,ids:string[])=>{rows=rows.filter(r=>ids.includes(r[k]));return q;},
    order:(key:string,opt?:{ascending?:boolean})=>{sorts.push({key,direction:opt?.ascending===false?-1:1});return q;},
    range:(lo:number,hi:number)=>{start=lo;end=hi+1;return q;},
    limit:(n:number)=>{end=n;return q;},
    maybeSingle:async()=>{const {data,error}=result();return {data:data?.[0]??null,error:data&&data.length>1?'ambiguous':error};},
    then:(resolve:(v:unknown)=>unknown)=>resolve(result()),
    insert:f.unexpected,update:f.unexpected,delete:f.unexpected,upsert:f.unexpected,
  };
  return q;
}}}));

import { GET as session } from '@/app/api/auth/session/route';
import { GET as tasks } from '@/app/api/dashboard/property-tasks/route';
import { GET as payout } from '@/app/api/dashboard/owner-payout-report/route';
import {GET,POST} from '../route';
import {emptyTimestamps} from '@/lib/ru-commercial-pilot/lifecycle';
const a='20000000-0000-4000-8000-000000000001',b='20000000-0000-4000-8000-000000000002',foreign='20000000-0000-4000-8000-000000000003';
const post=(body:unknown)=>POST(new Request('http://localhost/api/cabinet/unified-subscription',{method:'POST',body:JSON.stringify(body)}));
function reportState(p:string,status='report_ready'){
 const start=new Date('2026-11-01T10:00:00Z'),end=new Date('2026-11-15T10:00:00Z'),generated=new Date('2026-11-15T10:01:00Z');
 return {accountId:f.account,propertyId:p,status,timestamps:{...emptyTimestamps(),readyAt:start,pilotStartedAt:start,pilotEndsAt:end,pilotCompletedAt:end,reportReadyAt:generated},
  report:{version:1,accountId:f.account,propertyId:p,windowStart:start.toISOString(),windowEnd:end.toISOString(),generatedAt:generated.toISOString(),coverage:'canonical_records_created_during_pilot',metrics:{bookingRecordsCreated:1,guestConversationsCreated:1,guestUserTurns:1,guestAssistantTurns:1,guestOperatorTurns:0}}};
}
const me='10000000-0000-4000-8000-000000000011';
const other='10000000-0000-4000-8000-000000000012';
const second='10000000-0000-4000-8000-000000000002';
const member=(user_id:string,account_id:string,role:string,created_at='2026-03-01')=>({
  user_id,account_id,role,created_at,accounts:{id:account_id,name:account_id===f.account?'Север':'Юг',plan_code:'growth'},
});
const grant=(property_id:string,user_id=me,account_id=f.account,role='owner')=>({account_id,property_id,user_id,role});
beforeEach(()=>{
 Object.assign(f,{role:'owner',host:true,legal:true,loggedIn:true});
 f.properties=[{id:a,name:'A',account_id:f.account},{id:b,name:'B',account_id:f.account},{id:foreign,name:'Foreign',account_id:'foreign'}];
 f.states.clear();f.states.set(f.account+'|'+a,reportState(a));f.states.set(f.account+'|'+b,reportState(b));
 f.actor=me; f.storageFailure=false; f.revokeOnRead=false; f.grantFailure=false; f.reads=[];
 f.unexpected.mockClear(); vi.stubGlobal('fetch',f.unexpected);
 f.rows={
   account_members:[{...member(me,f.account,'owner'),get role(){return f.role;}}],
   property_access_grants:[grant(a),grant(b)], subscriptions:[],booking_ops_records:[],ops_tasks:[],
   booking_cleaning_tasks:[],booking_ops_tasks:[],booking_ops_domain_events:[],owner_payout_reports:[],financial_ledger_entries:[],
 };
 f.orders=[];f.rpc.mockReset().mockResolvedValue({data:'order-local',error:null});
 vi.stubEnv('ASI_RU_UNIFIED_AMOUNT_MINOR','123456');vi.stubEnv('ASI_RU_UNIFIED_PERIOD_DAYS','30');
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();expect(f.unexpected).not.toHaveBeenCalled();});
describe('LAUNCH-01 owner unified order API',()=>{
 it('lists only owned valid reports and never returns provider payment IDs',async()=>{
   f.orders=[{id:'one',account_id:f.account,property_ids:[a],status:'pending'},{id:'two',account_id:'foreign',property_ids:[foreign],status:'paid'}];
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

const extra='20000000-0000-4000-8000-000000000004';
const early='10000000-0000-4000-8000-000000000000';
const booking='30000000-0000-4000-8000-000000000001';
const url='https://lab.invalid/';
const query=(p:string,workspace=f.account)=>'?'+new URLSearchParams({accountId:workspace,pilotProperty:p});
const current=async(params='')=>{
  const response=await session(new Request(url+'api/auth/session'+params));
  expect(response.headers.get('cache-control')).toContain('no-store');
  return response.json();
};
const loadUnit=async(handler:typeof tasks,visit='',accountId=second,propertyId=extra)=>{
  const response=await handler(new Request(url+'?'+new URLSearchParams({accountId,propertyId,bookingOpsRecordId:visit})));
  return {code:response.status,body:await response.json()};
};

function assigned() {
  f.rows.account_members.push(member(other,f.account,'owner'),member(me,second,'owner','2026-04-01'),
    member(me,early,'manager','2026-02-01'));
  f.rows.property_access_grants=[grant(a),grant(b,other),grant(extra,me,second),grant(foreign,me,early)];
  f.properties[0].name='Альфа';
  f.properties[1].name='Бета';
  f.properties[2].account_id=early;
  f.properties.push({account_id:second,id:extra,name:'Гамма'});
  const trial=reportState(extra);
  trial.accountId=second;
  trial.report.accountId=second;
  trial.report.metrics.bookingRecordsCreated=8;
  f.states.set(second+'|'+extra,trial);
}

function stay(){
  const scope={account_id:second,property_id:extra};
  f.rows.booking_ops_records.push({...scope,id:booking,normalized_status:'checked_out',check_in_at:'2026-10-04',check_out_at:'2026-10-06',guest_name:'private'});
  f.rows.ops_tasks.push({id:a,property_id:extra,reservation_id:booking,title:'Осмотр Гаммы',task_status:'open',assigned_to:null,created_at:'2026-10-06'});
  f.rows.booking_cleaning_tasks.push({id:b,booking_id:booking,property_id:extra,status:'verified',created_at:'2026-10-06'});
  f.rows.owner_payout_reports.push({...scope,id:a,booking_id:booking,finance_origin:'rpc_v2',currency:'RUB',gross_revenue_cents:296800,
    booking_refund_cents:12000,ota_commission_cents:14000,management_commission_cents:22000,operational_expenses_cents:8000,
    deposit_hold_cents:100000,deposit_retained_cents:0,cancellation_penalty_cents:null,owner_payout_cents:240800,balance_difference_cents:0});
  const entries = [
    ['booking_revenue','receivable','revenue',296800],['booking_refund','sales_returns','refund_clearing',12000],
    ['ota_commission','ota_expense','receivable',14000],['management_commission','commission_expense','management_payable',22000],
    ['cleaning_expense','operating_expense','expense_payable',8000],['deposit_hold','deposit_clearing','deposit_liability',100000],
    ['owner_payout','owner_settlement','owner_payable',240800],
  ] as const;
  for(const [type,dr,cr,n] of entries)for(const side of [dr,cr]){
    f.rows.financial_ledger_entries.push({...scope,booking_id:booking,currency:'RUB',entry_type:type,account_code:side,
      debit_cents:side===dr?n:0,credit_cents:side===cr?n:0});
  }
}

describe('owner cabinet | existing session and STR handlers',()=>{
  beforeEach(()=>{assigned();});
  it('chooses the same primary owner workspace ahead of an older manager role and scopes every order',async()=>{
    f.orders=[{account_id:f.account,id:'allowed',property_ids:[a]},{account_id:f.account,id:'mixed',property_ids:[a,b]},
      {account_id:f.account,id:'empty',property_ids:[]}];
    const s=await current();
    expect(s.account.id).toBe(f.account);
    expect(s.primaryOwnerAccountId).toBe(f.account);
    expect(s.ownerProperties.map((p:Row)=>p.propertyId)).toEqual([a,extra]);
    expect(s.ruCommercialPilot.report.propertyId).toBe(a);
    const billing=await (await GET()).json();
    expect(billing.properties.map((p:Row)=>p.id)).toEqual([a]);
    expect(billing.orders.map((o:Row)=>o.id)).toEqual(['allowed']);
    expect((await post({propertyIds:[b]})).status).toBe(409);
    expect(f.rpc).not.toHaveBeenCalled();
    expect(f.reads.every(key=>key===f.account+'|'+a)).toBe(true);
  });
  it('shows every assignment without requiring a pilot, across pages of grants',async()=>{
    f.states.clear();
    for(let i=100;i<201;i++){
      const id='40000000-0000-4000-8000-'+String(i).padStart(12,'0');
      f.properties.push({id,name:'Объект '+i,account_id:f.account});
      f.rows.property_access_grants.push(grant(id));
    }
    const s=await current();
    expect(s.ownerProperties).toHaveLength(103);
    expect(new Set(s.ownerProperties.map((p:Row)=>p.propertyId)).size).toBe(103);
    expect(s.ruCommercialPilot).toBeNull();
    expect(f.reads).toEqual([f.account+'|'+a]);
  });
  it('retains the assignment and selects only a valid report at each lifecycle stage',async()=>{
    for(const status of ['application','setup','ready','pilot_active','pilot_completed','report_ready','continued','stopped']){
      const state=reportState(a,status);
      f.states.set(f.account+'|'+a,state);
      const s=await current(query(a));
      expect(s.ownerProperties).toHaveLength(2);
      expect(s.ruCommercialPilot.status).toBe(status);
      expect(Boolean(s.ruCommercialPilot.report)).toBe(['report_ready','continued','stopped'].includes(status));
    }
  });
  it('a second owner of the same workspace sees only their own status, report and property',async()=>{
    f.actor=other;
    const s=await current();
    expect(s.ownerProperties.map((p:Row)=>p.propertyId)).toEqual([b]);
    expect(s.ruCommercialPilot.report.propertyId).toBe(b);
    expect(JSON.stringify(s)).not.toContain('Альфа');
    expect((await current(query(a))).ruCommercialPilot).toBeNull();
    expect(f.reads).toEqual([f.account+'|'+b]);
  });
  it('never substitutes the latest account pilot for an invalid explicit selection',async()=>{
    for(const q of [query(b),query(a,second),query(extra),query(a)+'&pilotProperty='+a,
      query(a)+'&accountId='+second,'?pilotProperty=','?accountId='+second,query(foreign,early)]){
      const s=await current(q);
      expect(s.ruCommercialPilot).toBeNull();
      expect(s.selectedPropertyId).toBeNull();
      expect(s.account.id).toBe(f.account);
    }
    expect(f.reads).toEqual([]);
  });
  it('rejects stale grants, missing membership and mismatched property ownership',async()=>{
    f.rows.account_members=f.rows.account_members.filter(m=>m.account_id!==second);
    f.properties[0].account_id=second;
    const s=await current();
    expect(s.ownerProperties).toEqual([]);
    expect(s.ruCommercialPilot).toBeNull();
    expect(f.reads).toEqual([]);
  });
  it('withholds mismatched state, unrelated reports, invalid metrics and future reports',async()=>{
    const state=reportState(a);
    state.propertyId=b;
    f.states.set(f.account+'|'+a,state);
    expect((await current()).ruCommercialPilot).toBeNull();
    state.propertyId=a;
    state.report.propertyId=b;
    expect((await current()).ruCommercialPilot.report).toBeNull();
    state.report.propertyId=a;
    state.report.metrics.bookingRecordsCreated=-1;
    expect((await current()).ruCommercialPilot.report).toBeNull();
    state.report.metrics.bookingRecordsCreated=1;
    state.timestamps.reportReadyAt=new Date('2099-01-01');
    state.report.generatedAt=state.timestamps.reportReadyAt.toISOString();
    expect((await current()).ruCommercialPilot.report).toBeNull();
  });
  it('still lists assignments when the pilot store fails and never passes through private report fields',async()=>{
    f.storageFailure=true;
    const failed=await current();
    expect(failed.ownerProperties).toHaveLength(2);
    expect(failed.ruCommercialPilot).toBeNull();
    f.storageFailure=false;
    const saved=f.states.get(f.account+'|'+a).report;
    saved.privateNote='private-field';
    saved.metrics.privateNote='private-field';
    const result=await current();
    expect(result.ruCommercialPilot.report.propertyId).toBe(a);
    expect(JSON.stringify(result)).not.toContain('private-field');
  });
  it('fails closed at the grant boundary and during a withdrawal before the report response',async()=>{
    f.grantFailure=true;
    const unavailable=await current();
    expect(unavailable.ownerProperties).toBeNull();
    expect(unavailable.ruCommercialPilot).toBeNull();
    expect(f.reads).toEqual([]);
    f.grantFailure=false; f.revokeOnRead=true;
    const revoked=await current();
    expect(revoked.ownerProperties).toBeNull();
    expect(revoked.ruCommercialPilot).toBeNull();
    expect((await current()).ownerProperties).toEqual([]);
  });
  it('never resolves a pilot for an anonymous client, international host or manager',async()=>{
    f.loggedIn=false;expect((await current()).user).toBeNull();
    f.loggedIn=true;f.host=false;expect((await current(query(a))).ruCommercialPilot).toBeNull();
    f.host=true;f.role='manager';f.rows.account_members=f.rows.account_members.slice(0,1);
    expect((await current()).ruCommercialPilot).toBeNull();
    expect(f.reads).toEqual([]);
  });
  it('reuses UnitWork and the confirmed financial journal in the selected workspace, then revokes all reads',async()=>{
    stay();
    const before=JSON.stringify(f.rows);
    const home=await current();
    const selected=await current(query(extra,second));
    expect(selected.user.id).toBe(me);
    expect(selected.account.id).toBe(second);
    expect(selected.ruCommercialPilot.report.metrics.bookingRecordsCreated).toBe(8);
    expect((await current('?pilotProperty='+extra)).account.id).toBe(second);
    expect((await current()).account.id).toBe(f.account);
    const list=await loadUnit(tasks), detail=await loadUnit(tasks,booking), money=await loadUnit(payout,booking);
    expect(list.body.visits.map((v:Row)=>v.id)).toEqual([booking]);
    expect(detail.body.tasks.some((row:Row)=>row.task_status==='cleaning_verified')).toBe(true);
    expect(money.body.journal).toHaveLength(14);
    expect(money.body.report.owner_payout_cents).toBe(240800);
    expect(money.body.settlementStatus).toBe('CALCULATED_NOT_BANK_VERIFIED');
    expect((await loadUnit(tasks,booking,f.account,a)).code).toBe(404);
    expect((await loadUnit(payout,booking,f.account,b)).code).toBe(403);
    expect(JSON.stringify(f.rows)).toBe(before);
    f.rows.owner_payout_reports[0].ota_commission_cents=null;
    expect((await loadUnit(payout,booking)).code).toBe(422);
    f.states.delete(second+'|'+extra);
    const noPilot=await current(query(extra,second));
    expect(noPilot.ownerProperties).toHaveLength(2);
    expect(noPilot.ruCommercialPilot).toBeNull();
    f.rows.property_access_grants=f.rows.property_access_grants.filter(g=>g.property_id!==extra);
    const revoked=await current(query(extra,second));
    const denied=await loadUnit(tasks,booking);
    expect(revoked.ownerProperties.map((p:Row)=>p.propertyId)).toEqual([a]);
    expect(revoked.ruCommercialPilot).toBeNull();
    expect(denied.code).toBe(403);
    expect((await loadUnit(payout,booking)).code).toBe(403);
    expect(f.rpc).not.toHaveBeenCalled();
    if(process.env.ASI_CABINET_TEST_FIXTURES==='1'){
      console.info('CABINET_FIXTURES='+JSON.stringify({home,selected,noPilot,list,detail,money,revoked,denied}));
    }
  });
});
