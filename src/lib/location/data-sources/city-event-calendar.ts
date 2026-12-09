const ORIGIN='https://visit-petersburg.ru';
export const SPB_COMMITTEE_URL=ORIGIN+'/event/committee/';
export const MOSCOW_SPORT_URL='https://liga.sport.mos.ru/';
export type CityEvent={id:string;name:string;venue:string;startsOn:string;endsOn:string;sourceUrl:string};
export type CityCalendar={status:'partial'|'unavailable';checkedAt:string;sourceUrl:string;coverage:'committee_first_page'|'moscow_ski_league_schedule';events:CityEvent[]};
function text(s:string){return s.replace(/<!--[^]*?-->/g,'').replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/g,' ').replace(/&quot;/g,'"').replace(/&laquo;/g,'«').replace(/&raquo;/g,'»').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();}
function iso(s:string){const m=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);if(!m)return null;const d=m[3]+'-'+m[2]+'-'+m[1],t=Date.parse(d+'T00:00:00Z');return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===d?d:null;}
export function cityCalendarCode(locality?:string,adminArea1?:string):'spb'|'moscow'|null{
  const norm=(x?:string)=>x?.trim().toLocaleLowerCase('ru').replace(/^г\.?\s+/u,'').replace(/^город\s+/u,'');
  const city=norm(locality),region=norm(adminArea1);
  if(city==='москва'||city==='moscow'||region==='москва'||region==='moscow')return 'moscow';
  return city==='санкт-петербург'||city==='saint petersburg'||region==='санкт-петербург'||region==='saint petersburg'?'spb':null;
}
/** Strict projection of the public committee listing. Never execute or return HTML.
 * Does not infer daily attendance, overnight dates, venue coordinates or price premiums. */
export function parseSpbCommitteeCalendar(html:string,checkedAt:string):CityCalendar{
  const empty:CityCalendar={status:'unavailable',checkedAt,sourceUrl:SPB_COMMITTEE_URL,coverage:'committee_first_page',events:[]};
  if(html.length>1500000||!html.includes('id="events_list"'))return empty;
  const result=new Map<string,CityEvent>();const conflicted=new Set<string>();let cards=0;
  for(const match of html.matchAll(/<a\b([^>]{1,2048})>([\s\S]*?)<\/a>/gi)){
    const attrs=match[1],body=match[2];
    if(!/class="[^"]*\bblock-ajax-item\b[^"]*"/.test(attrs))continue;
    cards++;if(cards>90)return empty;
    const href=/href="([^"]+)"/.exec(attrs)?.[1];
    const title=/<span\b[^>]*class="item__title"[^>]*>([\s\S]*?)<\/span>/i.exec(body)?.[1];
    const venue=/<span\b[^>]*class="item__subtitle"[^>]*>([\s\S]*?)<\/span>/i.exec(body)?.[1];
    const dates=/<div\b[^>]*class="item__date"[^>]*>[\s\S]*?<span>([\s\S]*?)<\/span>/i.exec(body)?.[1];
    if(!href||!title||!venue||!dates)continue;
    let u:URL;try{u=new URL(href,ORIGIN);}catch{continue;}
    if(u.origin!==ORIGIN||!/^\/event\/[a-z0-9-]+\/$/.test(u.pathname)||u.search||u.hash)continue;
    const range=text(dates).split(/\s+-\s+/),start=iso(range[0]),end=iso(range[1]??range[0]);
    const name=text(title),place=text(venue);
    if(range.length>2||!start||!end||start>end||!name||name.length>240||!place||place.length>400)continue;
    const row={id:u.pathname,name,venue:place,startsOn:start,endsOn:end,sourceUrl:u.href};
    const prev=result.get(row.id);if(prev&&JSON.stringify(prev)!==JSON.stringify(row))conflicted.add(row.id);else result.set(row.id,row);
  }
  const events=[...result.values()].filter(e=>!conflicted.has(e.id)).sort((a,b)=>a.startsOn.localeCompare(b.startsOn)||a.id.localeCompare(b.id));
  return events.length?{...empty,status:'partial',events}:empty;
}

export function parseMoscowSportCalendar(html:string,checkedAt:string):CityCalendar{
 const empty:CityCalendar={status:'unavailable',checkedAt,sourceUrl:MOSCOW_SPORT_URL,coverage:'moscow_ski_league_schedule',events:[]};
 if(html.length>1500000||!html.includes('Московская лыжная лига'))return empty;
 const result=new Map<string,CityEvent>();
 for(const match of html.matchAll(/<time\b[^>]*class="race-date"[^>]*datetime="(\d{4}-\d{2}-\d{2})"[^>]*>[\s\S]*?<\/time>\s*<h3\b[^>]*class="race-location"[^>]*>([\s\S]*?)<\/h3>/gi)){
  const day=match[1],t=Date.parse(day+'T00:00:00Z'),venue=text(match[2]);
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==day||!venue||venue.length>240)continue;
  const id='moscow-ski:'+day+':'+venue;
  result.set(id,{id,name:'Московская лыжная лига — этап',venue,startsOn:day,endsOn:day,sourceUrl:MOSCOW_SPORT_URL});
  if(result.size>100)return empty;
 }
 const events=[...result.values()].sort((a,b)=>a.startsOn.localeCompare(b.startsOn));
 return events.length?{...empty,status:'partial',events}:empty;
}
