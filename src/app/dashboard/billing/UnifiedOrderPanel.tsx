'use client';
import { afterCommit } from '@/lib/ui/after-commit';
import { useEffect,useState } from 'react';
type Order={id:string;property_ids:string[];status:string;amount_minor:number;period_days:number|null;starts_at:string;ends_at:string};
type Portfolio={properties:{id:string;name:string}[];orders:Order[];tariff:{amountMinor:number;periodDays:number}|null};
export function UnifiedOrderPanel(){
 const [data,setData]=useState<Portfolio|null>(null);
 const [selected,setSelected]=useState<string[]>([]);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 async function load(){
   try{
     const r=await fetch('/api/cabinet/unified-subscription',{cache:'no-store'});const d=await r.json();
     if(!r.ok||!d.ok)throw new Error();
     setData(d);
     setSelected(old=>old.length?old.filter(id=>d.properties.some((p:{id:string})=>p.id===id)):d.properties.map((p:{id:string})=>p.id));
   }catch{setMessage('Не удалось загрузить условия оформления.');}
 }
 useEffect(() => afterCommit(()=>{void load();}),[]);
 async function prepare(){
   setBusy(true);setMessage('');
   try{
     const r=await fetch('/api/cabinet/unified-subscription',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({propertyIds:selected})});
     const d=await r.json();
     if(!r.ok||!d.ok)throw new Error();
     await load();setMessage('Заказ подготовлен. Оплата отключена; подписка не активирована.');
   }catch{setMessage('Заказ не оформлен. Проверьте отчёты, действующие заказы и согласованные условия.');}
   finally{setBusy(false);}
 }
 return <div className="space-y-4 mt-4">
   {data&&<><p className="text-sm text-slate-600">Выберите объекты с готовыми отчётами. Стоимость указана за согласованный набор объектов.</p>
   {data.properties.map(p=><label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(p.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,p.id]:old.filter(id=>id!==p.id))}/>{p.name||p.id}</label>)}
   {!data.properties.length&&<p className="text-sm">Сначала завершите пилот и получите итоговый отчёт.</p>}
   <button type="button" className="rounded border px-3 py-2 disabled:opacity-50" disabled={busy||!data.tariff||!selected.length} onClick={()=>void prepare()}>Подготовить заказ / продление</button>
   {data.orders.map(o=><div key={o.id} className="text-sm border-t pt-2"><p>{o.status==='paid'?'Оплачено':o.status==='pending'?'Ожидает оплаты':o.status==='revoked'?'Отозвано':'Отменено'} · {o.property_ids.length} объектов</p>
   {o.status==='paid'&&<p>Период: {new Date(o.starts_at).toLocaleDateString('ru-RU',{timeZone:'UTC'})} — {new Date(o.ends_at).toLocaleDateString('ru-RU',{timeZone:'UTC'})} (UTC)</p>}</div>)}</>}
   {message&&<p role="status" className="text-sm">{message}</p>}
 </div>;
}
