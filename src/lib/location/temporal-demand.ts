import { haversineMeters } from './geometry';
import type { MagnetItem } from './types';

export const AUDIENCE_SEGMENTS = ['corporate', 'family', 'students', 'tourists'] as const;
export type AudienceSegment = typeof AUDIENCE_SEGMENTS[number];
export type AudienceMix = Record<AudienceSegment, number>;
export const DEFAULT_TARGET_MIX: Readonly<AudienceMix> = Object.freeze({ corporate:40, family:40, students:10, tourists:10 });
type Point = {lat:number;lon:number};
type Evidence = {sourceUrl:string;observedAt:string};
export type LocationEvent = Evidence & {
  occurrenceId:string; name:string; kind:'concert'|'exhibition'|'conference'|'sports'|'festival'|'other';
  venue:Point; status:'scheduled'|'cancelled'; stayDates:readonly string[];
  expectedVisitors:number|null; nonLocalShare:number|null;
  audienceShare:AudienceMix|null; confidence:number|null;
};
export type EventDistancePolicy = {halfWeightDistanceM:number; maxDistanceM:number};
export type DayMarketEvidence = Evidence & {
  scopeId:string; stayDate:string; comparison:'ordinary'|'event_weather';
  availableNights:number; soldNights:number; roomRevenueRub:number;
};
export type WeatherDay = Evidence & {
  scopeId:string; stayDate:string; kind:'forecast'|'observation'|'climate_normal';
  temperatureC:number|null; precipitationProbability:number|null;
};
const finite=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max;
export function isAudienceMix(m:AudienceMix):boolean {
  return !!m && AUDIENCE_SEGMENTS.every(k=>finite(m[k],0,100)) && Math.abs(AUDIENCE_SEGMENTS.reduce((sum,k)=>sum+m[k],0)-100)<1e-8;
}
function point(p:Point){return !!p&&finite(p.lat,-90,90)&&finite(p.lon,-180,180);}
function date(s:string){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;}
function evidence(e:Evidence,now:number,maxAgeMs:number) {
  try {
    const u=new URL(e.sourceUrl);const at=Date.parse(e.observedAt);
    return u.protocol==='https:'&&!u.username&&!u.password&&Number.isFinite(at)&&at<=now&&now-at<=maxAgeMs;
  } catch {return false;}
}
const round=(n:number)=>Math.round(n*100)/100;
/**
 * A temporary, audience-conditioned proxy for event-related visitor pressure.
 * Never a number of booked nights or a price uplift. Distance settings are
 * an explicit scenario policy, not fitted coefficients or part of VZI.
 * stayDates are provided in venue-local civil dates by a trusted calendar
 * adapter, including any independently supported pre/post-event nights.
 */
export function evaluateEventCalendar(args:{
  origin:Point; stayDate:string; targetMix:AudienceMix; events:readonly LocationEvent[];
  policy:EventDistancePolicy; now:number; maxAgeMs:number;
}) {
  if(!point(args.origin)||!date(args.stayDate)||!isAudienceMix(args.targetMix)||!finite(args.now,1,Number.MAX_SAFE_INTEGER)||!finite(args.maxAgeMs,1,90*86400000)||
    !finite(args.policy.halfWeightDistanceM,1,100000)||!finite(args.policy.maxDistanceM,args.policy.halfWeightDistanceM,100000)) throw new Error('invalid_temporal_scenario');
  const seen=new Map<string,LocationEvent>();const conflicted=new Set<string>();
  for(const event of args.events) {
    if(!event.occurrenceId||!evidence(event,args.now,args.maxAgeMs))continue;
    const prev=seen.get(event.occurrenceId);
    if(prev&&JSON.stringify(prev)!==JSON.stringify(event))conflicted.add(event.occurrenceId);
    else seen.set(event.occurrenceId,event);
  }
  const matches=[];
  for(const [id,e] of seen) {
    if(conflicted.has(id)||e.status!=='scheduled'||!point(e.venue)||!Array.isArray(e.stayDates)||!e.stayDates.every(date)||!e.stayDates.includes(args.stayDate))continue;
    const distanceM=haversineMeters(args.origin.lat,args.origin.lon,e.venue.lat,e.venue.lon);
    if(!Number.isFinite(distanceM)||distanceM>args.policy.maxDistanceM)continue;
    const distanceWeight=1/(1+(distanceM/args.policy.halfWeightDistanceM)**2);
    const complete=finite(e.expectedVisitors,0,10000000)&&finite(e.nonLocalShare,0,1)&&e.audienceShare!==null&&isAudienceMix(e.audienceShare)&&finite(e.confidence,0,1);
    const overlap=complete?AUDIENCE_SEGMENTS.reduce((sum,k)=>sum+Math.min(args.targetMix[k],e.audienceShare![k]),0)/100:null;
    const weightedPressure=complete?round(e.expectedVisitors!*e.nonLocalShare!*overlap!*distanceWeight*e.confidence!):null;
    matches.push({occurrenceId:id,name:e.name,kind:e.kind,distanceM:Math.round(distanceM),distanceWeight:round(distanceWeight),weightedPressure,sourceUrl:e.sourceUrl,observedAt:e.observedAt});
  }
  matches.sort((a,b)=>(b.weightedPressure??-1)-(a.weightedPressure??-1)||a.distanceM-b.distanceM||a.occurrenceId.localeCompare(b.occurrenceId));
  return {stayDate:args.stayDate,events:matches,conflictingOccurrences:[...conflicted],
    // Do not sum attendance across overlapping events: one visitor can attend several.
    strongestPressure:matches.length&&matches.every(x=>x.weightedPressure!==null)&&!conflicted.size?Math.max(...matches.map(x=>x.weightedPressure!)):null,
    priceUpliftPercent:null,coverage:'not_certified' as const};
}
/** Compare scoped, matched realized market observations only. An uplift is
 * an observed difference, not a causal claim or a forecast. No inference
 * from event weight, weather or the permanent location index. */
export function compareDayMarket(args:{ordinary:DayMarketEvidence; eventWeather:DayMarketEvidence; now:number; maxAgeMs:number}){
  const a=args.ordinary,b=args.eventWeather;
  function valid(x:DayMarketEvidence){
    return evidence(x,args.now,args.maxAgeMs)&&date(x.stayDate)&&x.stayDate<new Date(args.now).toISOString().slice(0,10)&&x.scopeId.trim().length>0&&finite(x.availableNights,1,1e7)&&Number.isInteger(x.availableNights)&&finite(x.soldNights,0,x.availableNights)&&Number.isInteger(x.soldNights)&&finite(x.roomRevenueRub,0,1e12)&&(x.soldNights>0||x.roomRevenueRub===0);
  }
  if(!valid(a)||!valid(b)||a.scopeId!==b.scopeId||a.comparison!=='ordinary'||b.comparison!=='event_weather'||a.stayDate===b.stayDate)return null;
  const metric=(x:DayMarketEvidence)=>({adrRub:x.soldNights?round(x.roomRevenueRub/x.soldNights):null,occupancyPct:round(x.soldNights/x.availableNights*100),revparRub:round(x.roomRevenueRub/x.availableNights)});
  const ordinary=metric(a),eventWeather=metric(b);
  return {ordinary,eventWeather,revparDifferenceRub:round(eventWeather.revparRub-ordinary.revparRub),
    revparDifferencePct:ordinary.revparRub>0?round((eventWeather.revparRub/ordinary.revparRub-1)*100):null,
    interpretation:'observed_comparison_not_causal' as const};
}
/** Weather facts do not receive a universal occupancy multiplier. Climate
 * normals must not be presented as a weather forecast for a specific date. */
export function weatherContext(args:{scopeId:string;stayDate:string;weather:WeatherDay|null;now:number;maxAgeMs:number}) {
  const w=args.weather;
  if(!w||!date(args.stayDate)||w.scopeId!==args.scopeId||w.stayDate!==args.stayDate||!evidence(w,args.now,args.maxAgeMs)||
    !['forecast','observation','climate_normal'].includes(w.kind)||
    (w.temperatureC!==null&&!finite(w.temperatureC,-90,65))||(w.precipitationProbability!==null&&!finite(w.precipitationProbability,0,100)))return null;
  return {kind:w.kind,stayDate:w.stayDate,temperatureC:w.temperatureC,precipitationProbability:w.precipitationProbability,sourceUrl:w.sourceUrl,observedAt:w.observedAt,priceUpliftPercent:null};
}
/** Mapped venues are leads for calendar lookup, not confirmed future events. */
export function nearbyEventVenueCandidates(magnets:readonly MagnetItem[],radiusM=10000){
  const seen=new Set<string>();
  return magnets.filter(m=>['convention','stadium','entertainment'].includes(m.categoryId)&&m.strengthClass!=='weak'&&m.name.trim()&&finite(m.distance,0,radiusM)&&point(m))
    .sort((a,b)=>a.distance-b.distance||a.name.localeCompare(b.name)).filter(m=>{
      const key=m.name.trim().toLocaleLowerCase('ru')+'|'+m.lat.toFixed(5)+'|'+m.lon.toFixed(5);
      if(seen.has(key))return false;seen.add(key);return true;
    }).map(m=>({name:m.name,distanceM:Math.round(m.distance),category:m.categoryLabel}));
}
