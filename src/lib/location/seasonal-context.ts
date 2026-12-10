import type {ClimateProfile} from './data-sources/climate-context';
import type {CityCalendar} from './data-sources/city-event-calendar';
import {calendarScenario} from './federal-calendar';
import {isAudienceMix,type AudienceMix} from './temporal-demand';
export type RegionalNightSeries={regionId:string;sourceUrl:string;indicator:'collective_accommodation_person_nights';unit:'person_nights';methodologyId:string;year:number;months:readonly number[]};
const round=(n:number)=>Math.round(n*100)/100;
/** Daily-average person nights, normalized within each complete year before pooling.
 * Never a local apartment occupancy rate. Require comparable definitions across years.
 */
export function deriveRegionalSeasonality(regionId:string,series:readonly RegionalNightSeries[],completedYear:number){
 if(!regionId.trim()||!Number.isInteger(completedYear)||completedYear<2000||completedYear>2100||series.length<2||series.length>10)return null;
 const years=new Set<number>(),definition=series[0].methodologyId;
 const vectors:number[][]=[];
 for(const s of series){
  let url:URL;try{url=new URL(s.sourceUrl);}catch{return null;}
  if(s.regionId!==regionId||s.indicator!=='collective_accommodation_person_nights'||s.unit!=='person_nights'||!definition||s.methodologyId!==definition||url.protocol!=='https:'||url.username||url.password||
   !Number.isInteger(s.year)||s.year<2000||s.year>completedYear||years.has(s.year)||s.months.length!==12||!s.months.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e10))return null;
  years.add(s.year);
  const days=s.months.map((_,i)=>new Date(Date.UTC(s.year,i+1,0)).getUTCDate());
  const total=s.months.reduce((a,b)=>a+b,0),avg=total/days.reduce((a,b)=>a+b,0);
  if(!avg)return null;
  vectors.push(s.months.map((n,i)=>n/days[i]/avg*100));
 }
 return {kind:'regional_historical_context' as const,regionId,years:[...years].sort(),sources:[...new Set(series.map(s=>s.sourceUrl))],methodologyId:definition,
  months:Array.from({length:12},(_,i)=>({month:i+1,index:round(vectors.reduce((sum,v)=>sum+v[i],0)/vectors.length),minHistoricalIndex:round(Math.min(...vectors.map(v=>v[i]))),maxHistoricalIndex:round(Math.max(...vectors.map(v=>v[i])))})),localOccupancy:null};
}
export type RegionalSeasonality=NonNullable<ReturnType<typeof deriveRegionalSeasonality>>;
/** Expose all evidence layers side by side, with dates counted only once.
 * Calendar announcements aren't measured lodging pressure. Never turn climate,
 * regional nights, or the user's target audience shares into invented RevPAR.
 */
export function buildSeasonalContext(input:{year:number;mix:AudienceMix;excluded:readonly string[];additional:readonly string[];climate:ClimateProfile|null;city:CityCalendar|null;regional:RegionalSeasonality|null}){
 const c=calendarScenario(input.year,input.excluded,input.additional);
 if(!c||!isAudienceMix(input.mix))return null;
 const special=new Set(c.dates);
 const months=Array.from({length:12},(_,i)=>({month:i+1,calendarScenarioDays:0,announcedCityDays:input.city?.status==='partial'?0:null,overlappingDays:input.city?.status==='partial'?0:null,temperatureC:input.climate?.months[i]?.temperatureC??null,precipitationMmDay:input.climate?.months[i]?.precipitationMmDay??null,regionalNightIndex:input.regional?.months[i]?.index??null}));
 for(const d of c.base.days){
  const row=months[Number(d.date.slice(5,7))-1],selected=special.has(d.date);
  if(selected)row.calendarScenarioDays++;
  if(input.city?.status==='partial'&&input.city.events.some(e=>e.startsOn<=d.date&&d.date<=e.endsOn)){row.announcedCityDays!++;if(selected)row.overlappingDays!++;}
 }
 const missing=['local_segment_booking_history','local_date_specific_price_response','short_term_weather_forecast'];
 if(!input.regional)missing.push('regional_monthly_series');
 if(!input.climate)missing.push('climate_normals');
 if(input.city?.status!=='partial')missing.push('city_event_calendar');
 return {status:'evidence_context_only' as const,year:input.year,months,missing,targetMix:input.mix,
  strategy:input.mix.tourists>=50?'tourism_exposure_review' as const:'diversified_demand_review' as const,
  forecast:null,annualIncome:null};
}
