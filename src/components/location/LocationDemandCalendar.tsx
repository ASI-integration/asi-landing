'use client';
import { afterCommit } from '@/lib/ui/after-commit';
import {useEffect,useMemo,useState} from 'react';
import type {AnnualCalendarSelection} from './LocationAnnualIncome';
import {calendarScenario,FEDERAL_CALENDAR_YEARS,type CalendarYear} from '@/lib/location/federal-calendar';
const MONTHS=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
export function LocationDemandCalendar({selection,onChange}:{selection:AnnualCalendarSelection;onChange:(s:AnnualCalendarSelection)=>void}){
  // Stable server/client initial value. Update from civil date after hydration.
  const {year,excluded,additional}=selection;
  const [month,setMonth]=useState(0);
  const [draft,setDraft]=useState('');
  useEffect(() => afterCommit(()=>{
    const now=new Date(),y=now.getFullYear();
    if(y===2026||y===2027){onChange({year:y,excluded:[],additional:[]});setMonth(now.getMonth());}
  }),[onChange]);
  const result=useMemo(()=>calendarScenario(year,excluded,additional)!,[year,excluded,additional]);
  const rows=result.base.days.filter(d=>Number(d.date.slice(5,7))===month+1);
  const changeYear=(y:CalendarYear)=>{onChange({year:y,excluded:[],additional:[]});setDraft('');};
  const isRest=(d:string)=>result.base.days.some(x=>x.date===d&&x.kind!=='working'&&x.kind!=='transferred_work');
  const toggle=(d:string,on:boolean)=>{
    if(isRest(d))onChange({...selection,excluded:on?excluded.filter(x=>x!==d):[...new Set([...excluded,d])],additional:additional.filter(x=>x!==d)});
    else onChange({...selection,additional:on?[...new Set([...additional,d])]:additional.filter(x=>x!==d)});
  };
  return <section aria-label="Федеральный календарь спроса" className="space-y-3 border-t border-slate-800 pt-4">
    <h3 className="text-lg font-semibold text-slate-100">Календарь праздников и выходных РФ</h3>
    <p className="text-sm text-slate-300">ASI автоматически включает федеральные праздники и выходные по пятидневной рабочей неделе. Переносы учтены. При желании измените только свой сценарий, не официальный календарь.</p>
    <div className="flex flex-wrap gap-2">
      <label className="text-sm text-slate-300">Год <select aria-label="Год календаря" value={year} onChange={e=>changeYear(Number(e.target.value) as CalendarYear)} className="bg-slate-900 rounded p-2 border border-slate-700">{FEDERAL_CALENDAR_YEARS.map(y=><option key={y}>{y}</option>)}</select></label>
      <label className="text-sm text-slate-300">Месяц <select aria-label="Месяц календаря" value={month} onChange={e=>setMonth(Number(e.target.value))} className="bg-slate-900 rounded p-2 border border-slate-700">{MONTHS.map((m,i)=><option value={i} key={m}>{m}</option>)}</select></label>
    </div>
    <div className="grid grid-cols-7 gap-1" role="group" aria-label="Дни выбранного месяца">
      {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(d=><span key={d} className="text-xs text-center text-slate-400">{d}</span>)}
      {Array.from({length:(new Date(rows[0].date+'T00:00:00Z').getUTCDay()+6)%7},(_,i)=><span key={'blank'+i}/>)}
      {rows.map(d=>{
        const active=result.dates.includes(d.date),rest=isRest(d.date),label=d.date+' — '+d.name+(active?' — включено в сценарий':' — не включено в сценарий');
        return <button key={d.date} type="button" aria-label={label} aria-pressed={active} title={label} onClick={()=>toggle(d.date,!active)} className={'min-h-[40px] rounded border text-sm '+(active?'bg-indigo-950 text-indigo-100 border-indigo-500':rest?'border-indigo-700 text-indigo-400 line-through':'border-slate-800 text-slate-400')}>{Number(d.date.slice(-2))}{d.kind==='transferred_work'?'*':''}</button>;
      })}
    </div>
    <p className="text-xs text-slate-400">* — рабочий день по переносу. Нажмите на дату, чтобы включить или исключить её из сценария. Это не прогноз цены или загрузки.</p>
    <div className="space-y-1 text-sm text-slate-300">{rows.filter(d=>d.kind==='holiday'||d.kind==='transferred_rest'||d.kind==='transferred_work').map(d=><div key={d.date}>{d.date.slice(8)} — {d.name}</div>)}</div>
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm text-slate-300">Дополнительная условная дата <input type="date" aria-label="Дополнительная условная дата" min={year+'-01-01'} max={year+'-12-31'} value={draft} onChange={e=>setDraft(e.target.value)} className="block rounded bg-slate-900 p-2 border border-slate-700"/></label>
      <button type="button" disabled={!result.base.days.some(d=>d.date===draft)} onClick={()=>{toggle(draft,true);setDraft('');}} className="rounded border border-indigo-500 px-3 py-2 text-sm text-indigo-200 disabled:opacity-40">Добавить в сценарий</button>
    </div>
    <p className="text-sm text-slate-300">Официальные дни отдыха: {result.officialDays}. Учтено в сценарии: {result.dates.length}. Исключено: {result.excludedDays}. Дополнительные условные даты: {result.addedDays}.</p>
    <button type="button" onClick={()=>{onChange({year,excluded:[],additional:[]});setDraft('');}} className="text-sm underline text-indigo-200">Восстановить автоматический календарь ASI</button>
    <p className="text-xs text-slate-400">Источник: <a className="underline" href={result.base.sourceUrl} target="_blank" rel="noreferrer">Постановление Правительства РФ {result.base.revision}</a>, ст. 112 ТК РФ. Проверено {result.base.checkedOn}. Доступны версии 2026 и 2027 годов. Региональные праздники пока не подключены. Городские мероприятия отображаются отдельно.</p>
  </section>;
}
