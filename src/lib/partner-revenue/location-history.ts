import type {NightlyRevenueObservation} from './contract';

type Observation=Pick<NightlyRevenueObservation,'stayDate'|'source'|'currency'|'availableInventory'|'soldInventory'|'realizedRoomRevenue'>&{observedAt:string};
type Bucket={days:number;available:number;sold:number;revenueKopecks:number};
const dayMs=86400000;
function validDate(s:string){const t=Date.parse(s+'T00:00:00Z');return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===s;}
const integer=(n:number,min:number,max:number)=>Number.isInteger(n)&&n>=min&&n<=max;
const empty=():Bucket=>({days:0,available:0,sold:0,revenueKopecks:0});
function add(b:Bucket,r:Observation){b.days++;b.available+=r.availableInventory;b.sold+=r.soldInventory;b.revenueKopecks+=Math.round(r.realizedRoomRevenue*100);}
function metrics(b:Bucket){
  const round=(n:number)=>Math.round(n*100)/100;
  return {observedDays:b.days,availableNights:b.available,soldNights:b.sold,revenueRub:b.revenueKopecks/100,
    occupancyPct:b.available?round(100*b.sold/b.available):null,adrRub:b.sold?round(b.revenueKopecks/100/b.sold):null,
    revparRub:b.available?round(b.revenueKopecks/100/b.available):null};
}
/** Owner-scoped, partner-reported history only. No market forecast or settlement attestation.
 * completedThrough is a conservative civil-date cutoff provided by server, never a browser request.
 * Missing dates are not empty nights. Conflicting duplicate nights are excluded, not summed.
 */
export function deriveLocationHistoricalBaseline(input:{observations:readonly Observation[];year:number;completedThrough:string;now:number}){
  if(!integer(input.year,2000,2100)||!validDate(input.completedThrough)||!Number.isFinite(input.now)||
    Date.parse(input.completedThrough+'T00:00:00Z')+dayMs>input.now)throw Error('invalid_history_period');
  const start=input.year+'-01-01',end=input.year+'-12-31',through=input.completedThrough<end?input.completedThrough:end;
  const expectedDays=through<start?0:Math.round((Date.parse(through)-Date.parse(start))/dayMs)+1;
  const accepted=new Map<string,Observation>(),conflicts=new Set<string>();
  let excluded=0;
  for(const r of input.observations){
    const t=Date.parse(r.observedAt);
    // 24h safety margin after the stay-date's UTC midnight avoids treating future
    // calendar snapshots as observed history. Actual settlement still unverified.
    if(r.source!=='partner_supplied'||r.currency!=='RUB'||!validDate(r.stayDate)||r.stayDate<start||r.stayDate>through||
      !Number.isFinite(t)||t>input.now||
      t<Date.parse(r.stayDate+'T00:00:00Z')+dayMs||
      !integer(r.availableInventory,0,100000)||!integer(r.soldInventory,0,r.availableInventory)||
      !Number.isFinite(r.realizedRoomRevenue)||r.realizedRoomRevenue<0||r.realizedRoomRevenue>1e9||(r.soldInventory===0&&r.realizedRoomRevenue!==0)){excluded++;continue;}
    const old=accepted.get(r.stayDate);
    if(old&&(old.availableInventory!==r.availableInventory||old.soldInventory!==r.soldInventory||old.realizedRoomRevenue!==r.realizedRoomRevenue))conflicts.add(r.stayDate);
    else accepted.set(r.stayDate,r);
  }
  const total=empty(),months=Array.from({length:12},empty);
  for(const [date,r] of accepted){if(conflicts.has(date))continue;add(total,r);add(months[Number(date.slice(5,7))-1],r);}
  return {status:total.days?'partner_reported_history' as const:'insufficient_data' as const,
    year:input.year,completedThrough:through,expectedDays,missingDays:Math.max(0,expectedDays-total.days),
    excludedRows:excluded,conflictingDays:conflicts.size,...metrics(total),
    months:months.map((b,i)=>({month:i+1,...metrics(b),revenueRub:b.days?b.revenueKopecks/100:null})),
    settlementVerified:false,marketRepresentative:false,annualForecast:null};
}
