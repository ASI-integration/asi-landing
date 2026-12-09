'use client';
import { useMemo, useState } from 'react';
import { buildH3MagnetDensitySummaryForAnalysis } from '@/lib/location/h3/magnet-aggregation';
import { nearbyEventVenueCandidates, type AudienceMix } from '@/lib/location/temporal-demand';
import { suggestAudienceStrategy } from '@/lib/location/audience-scenario';
import { LocationAnnualIncome,type AnnualCalendarSelection } from './LocationAnnualIncome';
import type { LocationAnalysis } from '@/lib/location/types';
import { LocationDemandCalendar } from './LocationDemandCalendar';
import { LocationAudienceScenario } from './LocationAudienceScenario';
import { LocationCityEvents } from './LocationCityEvents';
import { LocationMarketOffers } from './LocationMarketOffers';
import { LocationSeasonalContext } from './LocationSeasonalContext';
import type { LocalOfferSummary } from '@/lib/location/market-offers';
import { regionalNightContext } from '@/lib/location/data-sources/regional-night-context';
import type { CityCalendar } from '@/lib/location/data-sources/city-event-calendar';

const RADII=[1,3,5,10] as const;
type Radius=typeof RADII[number];
const TARGET_CATEGORIES=new Set(['business','hospital','specializedMedicalAnchor','university','convention','attraction','entertainment','stadium','airport','railway_station','strategicTransportHub']);
const km=(m:number)=>m<1000?Math.round(m)+' м':(m/1000).toLocaleString('ru-RU',{maximumFractionDigits:1})+' км';

export function LocationSpatialContext({analysis,lat,lon,rental=true,locality,adminArea1}:{analysis:LocationAnalysis;lat:number;lon:number;rental?:boolean;locality?:string;adminArea1?:string}){
  const [radius,setRadius]=useState<Radius>(3);
  const [market,setMarket]=useState<LocalOfferSummary|null>(null);
  const regional=useMemo(()=>regionalNightContext(locality,adminArea1),[locality,adminArea1]);
  const [cityCalendar,setCityCalendar]=useState<CityCalendar|null>(null);
  const [audienceOverride,setAudienceOverride]=useState<AudienceMix|null>(null);
  const recommended=useMemo(()=>suggestAudienceStrategy(analysis.magnets),[analysis.magnets]);
  const [calendar,setCalendar]=useState<AnnualCalendarSelection>({year:2027,excluded:[],additional:[]});
  const targetMagnets=useMemo(()=>analysis.magnets.filter(m=>TARGET_CATEGORIES.has(m.categoryId)&&m.strengthClass!=='weak'),[analysis.magnets]);
  const summary=useMemo(()=>buildH3MagnetDensitySummaryForAnalysis({analysis:{magnets:targetMagnets},lat,lon,options:{maxDistanceMeters:radius*1000,includeBoundaries:true,resolution:radius<=1?10:radius<=3?9:8}}),[targetMagnets,lat,lon,radius]);
  const venues=useMemo(()=>nearbyEventVenueCandidates(analysis.magnets,radius*1000),[analysis.magnets,radius]);
  const size=320,mid=size/2,scale=(mid-12)/(radius*1000),cos=Math.cos(lat*Math.PI/180);
  function project(p:{lat:number;lon:number}){return [mid+(p.lon-lon)*111320*cos*scale,mid-(p.lat-lat)*110540*scale];}
  return <section aria-label="Пространственный анализ и календарь спроса" className="mt-4 rounded-2xl border border-slate-800 bg-slate-950/60 p-4 sm:p-5 space-y-4">
    <h3 className="text-xl font-semibold text-slate-100">Источники спроса вокруг объекта</h3>
    <div role="group" aria-label="Радиус анализа" className="flex flex-wrap gap-2">
      {RADII.map(r=><button type="button" key={r} aria-pressed={radius===r} onClick={()=>{if(r!==radius){setMarket(null);setRadius(r);}}} className={'rounded-lg border px-3 py-2 text-sm '+(radius===r?'border-indigo-400 text-indigo-200':'border-slate-700 text-slate-400')}>{r} км</button>)}
    </div>
    {summary.cells.length>0?<svg viewBox="0 0 320 320" role="img" aria-label={'Гексагональная схема выявленных источников спроса в радиусе '+radius+' км'} className="w-full max-w-[500px] mx-auto">
      <rect width="320" height="320" fill="#101827" rx="8"/>
      {[.25,.5,.75,1].map(r=><circle key={r} cx={mid} cy={mid} r={(mid-12)*r} fill="none" stroke="#64748b" strokeOpacity=".4" strokeDasharray="3 4"/>)}
      {summary.cells.map(cell=><polygon key={cell.cell} points={(cell.boundary??[]).map(p=>project(p).join(',')).join(' ')} fill="#818cf8" fillOpacity={.15+.75*Math.max(0,Math.min(1,cell.intensity))} stroke="#a5b4fc" strokeWidth=".6"><title>{String(cell.totalCount) + " выявленных объектов"}</title></polygon>)}
      <circle cx={mid} cy={mid} r="5" fill="#fff" stroke="#0f172a" strokeWidth="2"/>
      <text x={mid+8} y={mid-8} fill="#e2e8f0" fontSize="10">Объект</text>
      <text x={mid} y="310" textAnchor="middle" fill="#94a3b8" fontSize="10">{radius} км от объекта по прямой</text>
    </svg>:<p className="text-sm text-slate-400">В выбранном радиусе нет отображаемых подтверждённых картографических объектов. Это не означает отсутствие спроса.</p>}
    <p className="text-sm text-slate-400">Схема построена по имеющимся геоданным; насыщенность показывает относительную концентрацию и расчётное влияние выявленных объектов, а не измеренный поток людей. Расстояния по прямой, не время в пути.</p>
    {rental&&<LocationAudienceScenario magnets={analysis.magnets} override={audienceOverride} onChange={setAudienceOverride} />}
    <LocationDemandCalendar selection={calendar} onChange={setCalendar} />
    <LocationCityEvents locality={locality} adminArea1={adminArea1} onCalendar={setCityCalendar} />
    {rental&&<LocationSeasonalContext lat={lat} lon={lon} mix={audienceOverride??recommended.mix} calendar={calendar} city={cityCalendar} locality={locality} adminArea1={adminArea1} />}
    {rental&&<LocationMarketOffers lat={lat} lon={lon} radius={radius} onSummary={setMarket} />}
    {rental&&<LocationAnnualIncome mix={audienceOverride??recommended.mix} calendar={calendar} analysis={analysis} recommendedMix={recommended.mix} radius={radius} market={market} regional={regional} city={cityCalendar} />}
    <div className="border-t border-slate-800 pt-4 space-y-3">
      <h3 className="text-lg font-semibold text-slate-100">Событийный спрос и погода</h3>
      <p className="text-sm text-slate-300">Концерты, выставки, конференции и соревнования могут создавать спрос на отдельные даты. Его необходимо оценивать отдельно от регулярного спроса.</p>
      {venues.length>0?<><p className="text-sm font-medium text-slate-200">Площадки для проверки календаря событий</p>
        <ul className="space-y-2">{venues.slice(0,8).map((v,i)=><li key={v.name+'-'+i} className="flex justify-between gap-3 text-sm text-slate-300"><span>{v.name}</span><span className="shrink-0 tabular-nums text-slate-400">{km(v.distanceM)}</span></li>)}</ul></>:<p className="text-sm text-slate-400">Подходящих площадок в текущей выборке не найдено.</p>}
      <p className="text-sm text-slate-400">Подтверждённый краткосрочный прогноз погоды и рыночное влияние мероприятий пока недоступны. Влияние на цены, загрузку и RevPAR не рассчитано.</p>
      <p className="text-sm text-slate-300">Для круглогодичной аренды важен регулярный спрос; пляжные объекты следует оценивать отдельно по сезонным доходам и расходам. События не заменяют базовую бизнес-модель.</p>
    </div>
  </section>;
}
