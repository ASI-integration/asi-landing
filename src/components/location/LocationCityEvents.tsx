'use client';
import { afterCommit } from '@/lib/ui/after-commit';
import {useEffect,useState} from 'react';
import {cityCalendarCode,SPB_COMMITTEE_URL,MOSCOW_SPORT_URL,type CityCalendar} from '@/lib/location/data-sources/city-event-calendar';
export function LocationCityEvents({locality,adminArea1,onCalendar}:{locality?:string;adminArea1?:string;onCalendar?:(data:CityCalendar|null)=>void}){
 const city=cityCalendarCode(locality,adminArea1);
 const [data,setData]=useState<CityCalendar|null>(null);
 const [failed,setFailed]=useState(false);
 useEffect(() => afterCommit(()=>{
   setData(null);setFailed(false);onCalendar?.(null);if(!city)return;
   const controller=new AbortController();
   fetch('/api/location-city-events?city='+city,{signal:controller.signal}).then(async res=>{if(!res.ok)throw Error('calendar_unavailable');return await res.json() as CityCalendar;}).then(value=>{if(!controller.signal.aborted){setData(value);onCalendar?.(value);}}).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
   return ()=>controller.abort();
 }),[city,onCalendar]);
 return <section aria-label="Городские мероприятия" className="space-y-3 border-t border-slate-800 pt-4">
   <h3 className="text-lg font-semibold text-slate-100">Официальные городские мероприятия</h3>
   {!city?<p className="text-sm text-slate-400">Для этого города автоматический источник пока не подключён или город не подтверждён геокодером.</p>:<>
   <p className="text-sm text-slate-300">Источник: <a href={city==="spb"?SPB_COMMITTEE_URL:MOSCOW_SPORT_URL} target="_blank" rel="noreferrer" className="underline text-indigo-200">{city==="spb"?"Visit Petersburg — мероприятия Комитета по развитию туризма":"Московская лыжная лига — официальный календарь этапов"}</a>. Подключён только этот раздел, не весь городской календарь.</p>
   {failed||data?.status==='unavailable'?<p className="text-sm text-slate-400">Календарь временно недоступен. Это не означает, что событий нет.</p>:!data?<p className="text-sm text-slate-400">Получаем официальные даты…</p>:<>
   <p className="text-xs text-slate-400">Получено: {data.checkedAt.slice(0,16).replace('T',' ')} UTC. Даты проведения не равны датам дополнительного спроса на ночёвки.</p>
   {data.events.map(event=><div key={event.id} className="rounded border border-slate-800 p-3 text-sm text-slate-300">
   <a href={event.sourceUrl} target="_blank" rel="noreferrer" className="text-indigo-200 underline">{event.name}</a>
   <p>{event.startsOn} — {event.endsOn}</p><p>{event.venue}</p>
   <p className="text-xs text-slate-400">Расстояние и влияние на цену пока не подтверждены.</p>
   </div>)}
   </>}
   </>}
   <p className="text-sm text-slate-400">Городские даты отображаются отдельно; ценовой эффект не добавляется автоматически, пока нет подтверждённых расстояний, состава посетителей и реакции рынка.</p>
 </section>;
}
