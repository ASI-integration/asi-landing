'use client';
import {useMemo,useState} from 'react';
import {calculateAnnualScenario,flatAnnualProfile,type AnnualProfile,type SegmentMonth,type InvestmentCosts} from '@/lib/location/annual-income-scenario';
import {AUDIENCE_SEGMENTS,type AudienceMix,type AudienceSegment} from '@/lib/location/temporal-demand';
import type {CalendarYear} from '@/lib/location/federal-calendar';
import type {LocationAnalysis} from '@/lib/location/types';
import type {LocalOfferSummary,MarketRadius} from '@/lib/location/market-offers';
import type {RegionalSeasonality} from '@/lib/location/seasonal-context';
import type {CityCalendar} from '@/lib/location/data-sources/city-event-calendar';
import {LocationConclusion} from './LocationConclusion';
const LABELS={corporate:'Деловые гости',family:'Семейные / медицинские',students:'Учебные поездки',tourists:'Туристы'};
const MONTHS=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const rub=(v:number|null)=>v===null?'Нет данных':v.toLocaleString('ru-RU',{maximumFractionDigits:0})+' ₽';
type Draft={adr:string;occ:string;specialAdr:string;specialOcc:string};
export function mergeAnnualDraft(base:Draft,override?:Partial<Draft>):Draft{return {...base,...override};}
const EMPTY:Draft={adr:'',occ:'',specialAdr:'',specialOcc:''};
const num=(v:string)=>v.trim()===''?NaN:Number(v);
const asMonth=(d:Draft):SegmentMonth=>({ordinary:{adrRub:num(d.adr),occupancyPct:num(d.occ)},special:{adrRub:num(d.specialAdr),occupancyPct:num(d.specialOcc)}});
export type AnnualCalendarSelection={year:CalendarYear;excluded:string[];additional:string[]};
function NumberField({label,value,onChange,max=10000000000,min=0}:{label:string;value:string;onChange:(v:string)=>void;max?:number;min?:number}){
  return <label className="block text-xs text-slate-400">{label}<input type="number" min={min} max={max} step="any" value={value} onChange={e=>onChange(e.target.value)} className="block w-full mt-1 rounded bg-slate-900 p-2 text-sm text-slate-200 border border-slate-700" /></label>;
}
export function LocationAnnualIncome({mix,calendar,analysis,recommendedMix,radius,market,regional,city}:{mix:AudienceMix;calendar:AnnualCalendarSelection;analysis:LocationAnalysis;recommendedMix:AudienceMix;radius:MarketRadius;market:LocalOfferSummary|null;regional:RegionalSeasonality|null;city:CityCalendar|null}){
  const [base,setBase]=useState<Draft>(EMPTY);
  const [overrides,setOverrides]=useState<Record<string,Partial<Draft>>>({});
  const [segment,setSegment]=useState<AudienceSegment>('tourists');
  const [month,setMonth]=useState(6);
  const [costDraft,setCostDraft]=useState({purchase:'',works:'',fixed:'',variable:'',expense:'',target:''});
  const profile=useMemo(()=>{
    if(Object.values(base).every(v=>v.trim()===''))return null;
    const m=asMonth(base),p=flatAnnualProfile(m.ordinary,m.special);
    const months=(k:AudienceSegment)=>p[k].map((x,i)=>overrides[k+':'+i]?asMonth(mergeAnnualDraft(base,overrides[k+':'+i])):x);
    const result:AnnualProfile={corporate:months('corporate'),family:months('family'),students:months('students'),tourists:months('tourists')};
    return result;
  },[base,overrides]);
  const costs:InvestmentCosts|null=Object.values(costDraft).every(v=>v==='')?null:{purchaseRub:costDraft.purchase===''?null:num(costDraft.purchase),initialWorksRub:num(costDraft.works),monthlyFixedRub:num(costDraft.fixed),variablePerSoldNightRub:num(costDraft.variable),revenueExpensePct:num(costDraft.expense),targetYieldPct:num(costDraft.target)};
  const result=calculateAnnualScenario({...calendar,mix,profile,costs});
  const recommendedAnnual=calculateAnnualScenario({...calendar,mix:recommendedMix,profile,costs});
  const key=segment+':'+month,override=mergeAnnualDraft(base,overrides[key]);
  const fields:readonly [keyof Draft,string,number][]=[['adr','Обычная ночь, ₽',10000000],['occ','Обычная загрузка, %',100],['specialAdr','Выбранная календарная дата, ₽',10000000],['specialOcc','Загрузка выбранных дат, %',100]];
  return <section aria-label="Годовая доходность и инвестиционная оценка" className="space-y-4 border-t border-slate-800 pt-4">
    <h3 className="text-xl font-semibold text-slate-100">Годовая доходность и инвестиционная оценка</h3>
    <LocationConclusion analysis={analysis} mix={mix} radius={radius} market={market} regional={regional} city={city} annual={result} recommendedAnnual={recommendedAnnual} />
    <p className="text-sm text-slate-300">Проверенных местных данных по фактическим ценам, загрузке и сезонности пока недостаточно. Автоматический рыночный прогноз не опубликован. При необходимости можно рассчитать условный сценарий без ожидания данных.</p>
    <details className="space-y-3">
      <summary className="cursor-pointer text-indigo-200 text-sm">Указать свои финансовые допущения (необязательно)</summary>
      <p className="text-xs text-slate-400">Цена — выручка от проживания за проданную ночь. Загрузка задаётся отдельно. Выбранные календарные даты не обязательно дороже обычных. По умолчанию значения одинаковы для всех месяцев и ЦА, пока не заданы отдельные условия. Все поля базового сценария обязательны.</p>
      <div className="grid grid-cols-2 gap-2">{fields.map(([k,label,max])=><NumberField key={k} label={label} max={max} value={base[k]} onChange={v=>setBase(old=>({...old,[k]:v}))}/>)}</div>
      <details className="space-y-2">
        <summary className="cursor-pointer text-sm text-indigo-200">Отдельные значения по месяцу и ЦА</summary>
        <div className="flex flex-wrap gap-2">
          <label className="text-xs text-slate-400">ЦА <select value={segment} onChange={e=>setSegment(e.target.value as AudienceSegment)} className="bg-slate-900 rounded p-2">{AUDIENCE_SEGMENTS.map(k=><option key={k} value={k}>{LABELS[k]}</option>)}</select></label>
          <label className="text-xs text-slate-400">Месяц <select value={month} onChange={e=>setMonth(Number(e.target.value))} className="bg-slate-900 rounded p-2">{MONTHS.map((m,i)=><option key={m} value={i}>{m}</option>)}</select></label>
        </div>
        <div className="grid grid-cols-2 gap-2">{fields.map(([k,label,max])=><NumberField key={k} label={label} max={max} value={override[k]} onChange={v=>setOverrides(old=>({...old,[key]:{...old[key],[k]:v}}))}/>)}</div>
        <button type="button" className="text-sm underline text-indigo-200" onClick={()=>setOverrides(old=>Object.fromEntries(Object.entries(old).filter(([k])=>k!==key)))}>Вернуть базовые значения для этого месяца и ЦА</button>
      </details>
      <p className="text-sm font-medium text-slate-200">Расходы и покупка</p>
      <p className="text-xs text-slate-400">Для расчёта операционного денежного потока заполните все расходы (в том числе 0, если расход отсутствует) и целевую доходность. Цена покупки необязательна для оценки её условного потолка. Налоги, комиссии и прочие расходы должны быть учтены в заданных статьях. Кредиты, рост цены объекта и дисконтирование здесь не моделируются.</p>
      <div className="grid grid-cols-2 gap-2">{([['purchase','Цена покупки, ₽',1e10],['works','Ремонт и стартовые вложения, ₽',1e10],['fixed','Постоянные расходы / месяц, ₽',1e8],['variable','Расход на проданную ночь, ₽',1e7],['expense','Комиссии и прочие расходы, % выручки',100],['target','Целевая годовая доходность, %',100]] as const).map(([k,label,max])=><NumberField key={k} label={label} max={max} value={costDraft[k]} onChange={v=>setCostDraft(old=>({...old,[k]:v}))}/>)}</div>
      <button type="button" className="text-sm underline text-indigo-200" onClick={()=>{setBase(EMPTY);setOverrides({});setCostDraft({purchase:'',works:'',fixed:'',variable:'',expense:'',target:''});}}>Очистить допущения</button>
    </details>
    {result.status==='scenario_only'?<div className="space-y-3">
      <p className="text-sm font-semibold text-amber-300">Условный расчёт по вашим допущениям — не прогноз рынка, не инвестиционная рекомендация.</p>
      <p className="text-xs text-slate-400">Доли ЦА моделируют распределение доступных ночей, а не наблюдаемую структуру гостей. Календарные настройки применены к одному инвентарю без повторного подсчёта.</p>
      <div className="grid grid-cols-2 gap-2 text-sm text-slate-200">
        {[['Годовая выручка',rub(result.revenueRub)],['RevPAR',rub(result.revparRub)],['Загрузка',result.occupancyPct+'%'],['Операционный поток за год',rub(result.operatingCashRub)],['Доходность',result.yieldPct===null?'Нет данных':result.yieldPct+'%'],['Условная предельная цена покупки',rub(result.maxPurchaseRub)],['Убыточных месяцев',result.negativeMonths===null?'Нет данных':String(result.negativeMonths)],['Простая окупаемость',result.paybackYears===null?'Не рассчитана':result.paybackYears+' лет']].map(([label,value])=><div key={label} className="rounded border border-slate-800 p-2"><p className="text-xs text-slate-400">{label}</p><p className="font-semibold">{value}</p></div>)}
      </div>
      <p className="text-sm text-slate-300">{result.conclusion==='meets_assumed_target'?'При заданных допущениях расчёт достигает указанной цели доходности.':result.conclusion==='below_assumed_target'?'При заданных допущениях расчёт не достигает указанной цели доходности.':'Для сравнения с целью доходности не хватает цены покупки или расходов.'}</p>
      <div className="overflow-x-auto"><table className="w-full text-xs text-slate-300"><thead><tr><th className="text-left">Месяц</th><th>Выручка</th><th>RevPAR</th><th>Поток</th></tr></thead><tbody>{result.monthly.map(m=><tr key={m.month} className="border-t border-slate-800"><td className="py-2">{MONTHS[m.month-1]}</td><td>{rub(m.revenueRub)}</td><td>{rub(m.revparRub)}</td><td>{rub(m.operatingCashRub)}</td></tr>)}</tbody></table></div>
    </div>:<p className="text-sm text-slate-400">{result.status==='invalid_input'?'Проверьте диапазоны и заполнение расходов.':'Доходность не рассчитана: отсутствуют подтверждённые или явно заданные тарифы и загрузка.'}</p>}
  </section>;
}
