/** Federal five-day workweek calendar. Versioned legal facts, not a forecast.
 * Checked 2026-12-08 against Labour Code art.112 and Government decrees.
 * Unsupported years must not be silently extrapolated. */
const LAW='https://www.consultant.ru/document/cons_doc_LAW_34683/98ef2900507766e70ff29c0b9d8e2353ea80a1cf/';
const YEARS={
  2026:{decree:'№ 1466 от 24.09.2025',url:'https://www.consultant.ru/document/cons_doc_LAW_515170/',moves:[['01-03','01-09'],['01-04','12-31']]},
  2027:{decree:'№ 1187 от 17.09.2026',url:'https://www.consultant.ru/document/cons_doc_LAW_544706/',moves:[['01-02','11-05'],['01-03','12-31'],['02-20','02-22']]},
} as const;
export type CalendarYear=keyof typeof YEARS;
export const FEDERAL_CALENDAR_YEARS=[2026,2027] as const;
export type CalendarDay={date:string;kind:'working'|'weekend'|'holiday'|'transferred_rest'|'transferred_work';name:string;sourceUrl:string};
const HOLIDAYS:Record<string,string>={'01-01':'Новогодние каникулы','01-02':'Новогодние каникулы','01-03':'Новогодние каникулы','01-04':'Новогодние каникулы','01-05':'Новогодние каникулы','01-06':'Новогодние каникулы','01-07':'Рождество Христово','01-08':'Новогодние каникулы','02-23':'День защитника Отечества','03-08':'Международный женский день','05-01':'Праздник Весны и Труда','05-09':'День Победы','06-12':'День России','11-04':'День народного единства'};
export function federalCalendar(year:number){
  if(year!==2026&&year!==2027)return null;
  const revision=YEARS[year],days:CalendarDay[]=[];
  const from=new Map<string,string>(revision.moves),to=new Map<string,string>(revision.moves.map(([a,b])=>[b,a]));
  for(let t=Date.UTC(year,0,1);t<Date.UTC(year+1,0,1);t+=86400000){
    const d=new Date(t),date=d.toISOString().slice(0,10),md=date.slice(5),weekend=d.getUTCDay()===0||d.getUTCDay()===6;
    if(HOLIDAYS[md])days.push({date,kind:'holiday',name:HOLIDAYS[md],sourceUrl:LAW});
    else if(to.has(md))days.push({date,kind:'transferred_rest',name:'Перенесённый выходной',sourceUrl:revision.url});
    else if(from.has(md))days.push({date,kind:'transferred_work',name:'Рабочий день по переносу',sourceUrl:revision.url});
    else days.push({date,kind:weekend?'weekend':'working',name:weekend?'Выходной':'Рабочий день',sourceUrl:LAW});
  }
  // Art.112: weekend holidays outside Jan 1–8 move to next working day.
  for(const [i,d] of days.entries()){
    if(d.kind!=='holiday'||d.date.slice(5,7)==='01'||![0,6].includes(new Date(d.date+'T00:00:00Z').getUTCDay()))continue;
    const next=days.slice(i+1).find(x=>x.kind==='working');
    if(next){next.kind='transferred_rest';next.name='Выходной в связи с праздником: '+d.name;}
  }
  return {year,days,revision:revision.decree,sourceUrl:revision.url,checkedOn:'2026-12-08',scope:'RU federal five-day workweek' as const,localCoverage:'not_connected' as const};
}
export function calendarScenario(year:number,excluded:readonly string[],additional:readonly string[]){
  const base=federalCalendar(year);if(!base)return null;
  const valid=new Set(base.days.map(d=>d.date)),skip=new Set(excluded.filter(d=>valid.has(d))),extra=new Set(additional.filter(d=>valid.has(d)));
  const signals=base.days.filter(d=>d.kind==='holiday'||d.kind==='transferred_rest'||d.kind==='weekend');
  const included=signals.filter(d=>!skip.has(d.date)).map(d=>d.date);
  // Exclusions change only the scenario, never the official calendar.
  const dates=[...new Set([...included,...extra])].sort();
  return {base,dates,officialDays:signals.length,excludedDays:signals.filter(d=>skip.has(d.date)).length,addedDays:dates.filter(d=>!signals.some(s=>s.date===d)).length,priceUplift:null};
}
