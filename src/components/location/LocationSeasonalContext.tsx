'use client';
import { afterCommit } from '@/lib/ui/after-commit';
import {useEffect,useMemo,useState} from 'react';
import {climatePoint,type ClimateProfile} from '@/lib/location/data-sources/climate-context';
import type {CityCalendar} from '@/lib/location/data-sources/city-event-calendar';
import type {AudienceMix} from '@/lib/location/temporal-demand';
import {buildSeasonalContext} from '@/lib/location/seasonal-context';
import {regionalNightContext} from '@/lib/location/data-sources/regional-night-context';
import type {AnnualCalendarSelection} from './LocationAnnualIncome';
const months=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const fmt=(n:number|null)=>n===null?'—':n.toLocaleString('ru-RU',{maximumFractionDigits:1});
export function LocationSeasonalContext({lat,lon,mix,calendar,city,locality,adminArea1}:{lat:number;lon:number;mix:AudienceMix;calendar:AnnualCalendarSelection;city:CityCalendar|null;locality?:string;adminArea1?:string}){
 const [climate,setClimate]=useState<ClimateProfile|null>(null);
 const [loading,setLoading]=useState(true);
 const p=climatePoint(lat,lon),gridLat=p?.lat,gridLon=p?.lon;
 useEffect(() => afterCommit(()=>{
  setClimate(null);setLoading(true);
  if(gridLat===undefined||gridLon===undefined){setLoading(false);return;}
  const c=new AbortController();
  fetch('/api/location-climate?'+new URLSearchParams({lat:String(gridLat),lon:String(gridLon)}),{signal:c.signal})
   .then(async r=>{if(!r.ok)throw Error();return await r.json();})
   .then(r=>{if(!c.signal.aborted){if(r.status==='available'&&r.climate?.point.lat===gridLat&&r.climate?.point.lon===gridLon)setClimate(r.climate);setLoading(false);}})
   .catch(()=>{if(!c.signal.aborted)setLoading(false);});
  return()=>c.abort();
 }),[gridLat,gridLon]);
 const regional=useMemo(()=>regionalNightContext(locality,adminArea1),[locality,adminArea1]);
 const result=useMemo(()=>buildSeasonalContext({...calendar,mix,climate,city,regional}),[calendar,mix,climate,city,regional]);
 const peaks=regional?[...regional.months].sort((a,b)=>b.index-a.index||a.month-b.month).slice(0,3):[];
 const lows=regional?[...regional.months].sort((a,b)=>a.index-b.index||a.month-b.month).slice(0,3):[];
 if(!result)return null;
 return <section aria-label="Сезонные факторы" className="space-y-3 border-t border-slate-800 pt-4">
  <h3 className="text-xl font-semibold text-slate-100">Сезонные факторы — {calendar.year}</h3>
  <p className="text-sm text-slate-300">{result.strategy==='tourism_exposure_review'?'Выбранная стратегия существенно ориентирована на туристов. ASI выделяет климатические и событийные риски, требующие проверки. Это не подтверждение пляжного спроса.':'Выбранная стратегия распределяет спрос между разными аудиториями. ASI проверяет сезонные факторы отдельно от регулярных поездок.'}</p>
  <p className="text-sm text-slate-400">{loading?'Получаем климатические нормы…':climate?'Климатические нормы 1991–2020, NASA POWER / MERRA-2, региональная сетка. Не прогноз погоды.':'Климатические данные пока недоступны.'}</p>
  <div className="overflow-x-auto"><table className="w-full text-xs text-slate-300"><thead><tr><th className="text-left">Месяц</th><th>Индекс региона</th><th>°C</th><th>Осадки, мм/сут</th><th>Даты сценария</th><th>Дни событий*</th></tr></thead><tbody>
  {result.months.map(m=><tr key={m.month} className="border-t border-slate-800"><td className="py-2">{months[m.month-1]}</td><td>{fmt(m.regionalNightIndex)}</td><td>{fmt(m.temperatureC)}</td><td>{fmt(m.precipitationMmDay)}</td><td>{m.calendarScenarioDays}</td><td>{m.announcedCityDays===null?'—':m.announcedCityDays}</td></tr>)}
  </tbody></table></div>
  <p className="text-xs text-slate-400">* Только опубликованные даты подключённого раздела городской афиши; не число ночёвок. Пересекающиеся события не суммируются. Ноль означает отсутствие записей на этот месяц в текущей выборке, а не отсутствие мероприятий.</p>
  {climate&&<p className="text-xs text-slate-400">Источник: <a className="underline" href="https://power.larc.nasa.gov/" target="_blank" rel="noreferrer">NASA Langley Research Center POWER Project</a>, {climate.version}, получено {climate.observedAt.slice(0,10)}. Финансирование NASA Earth Science Division.</p>}
  {regional&&<div className="space-y-2 text-sm text-slate-300">
   <p className="font-medium">Автоматический ориентир сезонности региона</p>
   <p>Если историческая сезонная структура сохранится, наиболее высокие относительные уровни ночёвок ожидаются: {peaks.map(m=>months[m.month-1]+' ('+fmt(m.index)+')').join(', ')}.</p>
   <p>Наиболее низкие уровни: {lows.map(m=>months[m.month-1]+' ('+fmt(m.index)+')').join(', ')}. Это ориентир по коллективным средствам размещения, не прогноз бронирований конкретного объекта.</p>
   <p className="text-xs text-slate-400">Диапазон исторических значений наиболее высокого месяца: {fmt(peaks[0].minHistoricalIndex)}–{fmt(peaks[0].maxHistoricalIndex)}. Это разброс прошлых лет, не доверительный интервал будущего прогноза.</p>
  </div>}
  {regional?<p className="text-xs text-slate-400">{regional.regionName}: индекс числа человеко-ночей в коллективных средствах размещения, {regional.years.join(", ")}. 100 — среднесуточный уровень года; месяцы нормированы по числу дней. Источник: <a className="underline" href={regional.originalUrl} target="_blank" rel="noreferrer">Росстат / ЕМИСС 62301</a>, <a className="underline" href={regional.sources[0]} target="_blank" rel="noreferrer">копия НЦСЭД</a>, {regional.license}. Это региональная статистика, не загрузка квартиры. Версия данных фиксирована; автоматическое обновление пока не подключено.</p>:<p className="text-xs text-slate-400">Региональная статистика не сопоставлена с подтверждённым субъектом геокодера.</p>}
  <p className="text-sm text-slate-400">Нет сопоставимых местных данных по загрузке каждой ЦА и реакции цен на события. Автоматический финансовый прогноз не опубликован.</p>
 </section>;
}
