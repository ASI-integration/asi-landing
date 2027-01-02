'use client';
import { afterCommit } from '@/lib/ui/after-commit';
import {useEffect,useState} from 'react';
import {SUTOCHNO_FEED_URL,type LocalOfferSummary,type MarketRadius,type OfferCategory} from '@/lib/location/market-offers';
const money=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:0})+' ₽';
export function LocationMarketOffers({lat,lon,radius,onSummary}:{lat:number;lon:number;radius:MarketRadius;onSummary?:(data:LocalOfferSummary|null)=>void}){
 const [category,setCategory]=useState<OfferCategory>('flat'),[rooms,setRooms]=useState('1');
 const [data,setData]=useState<LocalOfferSummary|null>(null),[status,setStatus]=useState<'loading'|'unavailable'|'ready'>('loading');
 useEffect(() => afterCommit(()=>{
   setData(null);onSummary?.(null);setStatus('loading');const c=new AbortController();
   const p=new URLSearchParams({lat:String(lat),lon:String(lon),radius:String(radius),category,rooms});
   fetch('/api/location-market-offers?'+p,{signal:c.signal}).then(async res=>{if(!res.ok)throw Error();return await res.json();}).then(r=>{if(c.signal.aborted)return;if(r.status==='available'||r.status==='limited_sample'){setData(r);onSummary?.(r);setStatus('ready');}else setStatus('unavailable');}).catch(()=>{if(!c.signal.aborted)setStatus('unavailable');});
   return ()=>c.abort();
 }),[lat,lon,radius,category,rooms,onSummary]);
 return <section aria-label="Рынок аренды вокруг объекта" className="space-y-3 border-t border-slate-800 pt-4">
  <h3 className="text-lg font-semibold text-slate-100">Рыночные цены и конкуренция</h3>
  <div className="flex flex-wrap gap-2 text-sm text-slate-300">
   <label>Тип жилья <select className="rounded bg-slate-900 p-2" value={category} onChange={e=>{onSummary?.(null);setCategory(e.target.value as OfferCategory);}}><option value="flat">Квартира</option><option value="house">Дом</option><option value="room">Комната</option></select></label>
   <label>Комнат <select className="rounded bg-slate-900 p-2" value={rooms} onChange={e=>{onSummary?.(null);setRooms(e.target.value);}}><option value="">Любое число</option>{[0,1,2,3,4,5].map(n=><option key={n} value={n}>{n===0?'0 / студия':n}</option>)}</select></label>
  </div>
  <p className="text-xs text-slate-400">Радиус: {radius} км по прямой. Источник: <a href={SUTOCHNO_FEED_URL} target="_blank" rel="noreferrer" className="underline">публичный фид Суточно.ру</a>. Один источник не равен всему рынку.</p>
  {status==='loading'?<p className="text-sm text-slate-400">Проверяем рыночные данные…</p>:status==='unavailable'||!data?<p className="text-sm text-slate-400">Актуальная полная выгрузка пока недоступна. Цены не подставляются из географического индекса.</p>:<>
   <p className="text-sm text-slate-300">Подходящих объявлений: {data.offerCount}. Выгрузка: {data.generationAt.slice(0,10)}.</p>
   {data.priceWindow?<div className="grid grid-cols-3 gap-2 text-sm text-slate-200">{[['25-й процентиль',data.priceWindow.p25Rub],['Медиана',data.priceWindow.medianRub],['75-й процентиль',data.priceWindow.p75Rub]].map(([label,v])=><div key={String(label)} className="border border-slate-800 rounded p-2"><p className="text-xs text-slate-400">{label}</p><p className="font-semibold">{money(Number(v))}</p></div>)}</div>:<p className="text-sm text-slate-400">Недостаточная выборка для ценового диапазона (минимум 5 объявлений).</p>}
  </>}
  <p className="text-xs text-slate-400">Это заявленная суточная цена, без подтверждения конкретных дат, фактической загрузки или выручки. Не используется как реализованный ADR/RevPAR.</p>
 </section>;
}
