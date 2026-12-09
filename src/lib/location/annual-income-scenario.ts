import {AUDIENCE_SEGMENTS,isAudienceMix,type AudienceMix,type AudienceSegment} from './temporal-demand';
import {calendarScenario} from './federal-calendar';

export type NightAssumption={adrRub:number;occupancyPct:number};
export type SegmentMonth={ordinary:NightAssumption;special:NightAssumption};
export type AnnualProfile=Record<AudienceSegment,readonly SegmentMonth[]>;
export type InvestmentCosts={purchaseRub:number|null;initialWorksRub:number;monthlyFixedRub:number;variablePerSoldNightRub:number;revenueExpensePct:number;targetYieldPct:number};
const bounded=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max;
const round=(n:number)=>Math.round(n*100)/100;
function validNight(n:NightAssumption){return !!n&&bounded(n.adrRub,0,1e7)&&bounded(n.occupancyPct,0,100);}
export function calculateAnnualScenario(input:{year:number;mix:AudienceMix;profile:AnnualProfile|null;excluded:readonly string[];additional:readonly string[];costs:InvestmentCosts|null}){
  const calendar=calendarScenario(input.year,input.excluded,input.additional);
  if(!calendar||!isAudienceMix(input.mix))return {status:'invalid_input' as const};
  const {profile,costs}=input;
  if(!profile||AUDIENCE_SEGMENTS.some(k=>input.mix[k]>0&&(!Array.isArray(profile[k])||profile[k].length!==12||Array.from(profile[k]).some(m=>!m||!validNight(m.ordinary)||!validNight(m.special)))))return {status:'missing_market_assumptions' as const};
  if(costs&&(!bounded(costs.initialWorksRub,0,1e10)||!bounded(costs.monthlyFixedRub,0,1e8)||!bounded(costs.variablePerSoldNightRub,0,1e7)||!bounded(costs.revenueExpensePct,0,100)||!bounded(costs.targetYieldPct,.01,100)||(costs.purchaseRub!==null&&!bounded(costs.purchaseRub,1,1e10))))return {status:'invalid_input' as const};
  const selected=new Set(calendar.dates);
  const monthly=Array.from({length:12},(_,i)=>({month:i+1,availableNights:0,expectedSoldNights:0,revenueRub:0,specialNights:0,operatingCashRub:0}));
  for(const d of calendar.base.days){
    const row=monthly[Number(d.date.slice(5,7))-1],special=selected.has(d.date);
    row.availableNights++;if(special)row.specialNights++;
    // Mix is a scenario allocation of available inventory, not predicted guest share.
    // Every night has a single unit of inventory, even if several events overlap.
    for(const k of AUDIENCE_SEGMENTS){const share=input.mix[k]/100;if(!share)continue;const n=profile[k][row.month-1][special?'special':'ordinary'];const sold=share*n.occupancyPct/100;row.expectedSoldNights+=sold;row.revenueRub+=sold*n.adrRub;}
  }
  for(const m of monthly)if(costs)m.operatingCashRub=m.revenueRub*(1-costs.revenueExpensePct/100)-m.expectedSoldNights*costs.variablePerSoldNightRub-costs.monthlyFixedRub;
  const sum=(key:'availableNights'|'expectedSoldNights'|'revenueRub'|'operatingCashRub')=>monthly.reduce((n,m)=>n+m[key],0);
  const available=sum('availableNights'),sold=sum('expectedSoldNights'),revenue=sum('revenueRub'),net=costs?sum('operatingCashRub'):null;
  const capital=costs&&costs.purchaseRub!==null?costs.purchaseRub+costs.initialWorksRub:null;
  const maxPurchase=costs&&net!==null?Math.max(0,net/(costs.targetYieldPct/100)-costs.initialWorksRub):null;
  const rawYieldPct=capital&&net!==null?net/capital*100:null;
  const yieldPct=rawYieldPct===null?null:round(rawYieldPct);
  return {status:'scenario_only' as const,availableNights:available,expectedSoldNights:round(sold),occupancyPct:round(sold/available*100),adrRub:sold?round(revenue/sold):null,revparRub:round(revenue/available),revenueRub:round(revenue),operatingCashRub:net===null?null:round(net),negativeMonths:costs?monthly.filter(m=>m.operatingCashRub<0).length:null,maxPurchaseRub:maxPurchase===null?null:round(maxPurchase),yieldPct,paybackYears:capital&&net!==null&&net>0?round(capital/net):null,conclusion:rawYieldPct===null?'insufficient_costs':rawYieldPct>=costs!.targetYieldPct?'meets_assumed_target':'below_assumed_target',monthly:monthly.map(m=>({...m,expectedSoldNights:round(m.expectedSoldNights),revenueRub:round(m.revenueRub),operatingCashRub:costs?round(m.operatingCashRub):null,revparRub:round(m.revenueRub/m.availableNights)}))};
}
/** Explicit user assumptions, not an inferred local seasonal curve. */
export function flatAnnualProfile(ordinary:NightAssumption,special:NightAssumption):AnnualProfile{
  const months=()=>Array.from({length:12},()=>({ordinary:{...ordinary},special:{...special}}));
  return {corporate:months(),family:months(),students:months(),tourists:months()};
}
