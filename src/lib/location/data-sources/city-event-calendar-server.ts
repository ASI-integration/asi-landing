import 'server-only';
import {parseSpbCommitteeCalendar,SPB_COMMITTEE_URL,parseMoscowSportCalendar,MOSCOW_SPORT_URL,type CityCalendar} from './city-event-calendar';
const TTL=6*3600000,FAIL_TTL=15*60000,MAX_BYTES=1500000;
let cache:{value:CityCalendar;expires:number}|null=null;
let pending:Promise<CityCalendar>|null=null;
type Fetcher=typeof fetch;
export function createCommitteeCalendarLoader(fetcher:Fetcher,clock:()=>number=Date.now,city:"spb"|"moscow"="spb"){
  const sourceUrl=city==="spb"?SPB_COMMITTEE_URL:MOSCOW_SPORT_URL;
  let localCache:typeof cache=null,localPending:typeof pending=null;
  return async function load():Promise<CityCalendar>{
    const now=clock();if(localCache&&localCache.expires>now)return localCache.value;if(localPending)return localPending;
    localPending=(async()=>{
      const unavailable:CityCalendar={status:'unavailable',checkedAt:new Date(now).toISOString(),sourceUrl,coverage:city==='spb'?'committee_first_page':'moscow_ski_league_schedule',events:[]};
      let value=unavailable;
      try{
        const res=await fetcher(sourceUrl,{headers:{'User-Agent':'ASI-Global-Location/1.0','Accept':'text/html'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
        if(!res.ok||!res.body||!res.headers.get('content-type')?.toLowerCase().includes('text/html'))throw Error('source_unavailable');
        const reader=res.body.getReader(),decoder=new TextDecoder();let size=0,html='';
        try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>MAX_BYTES)throw Error('source_too_large');html+=decoder.decode(chunk.value,{stream:true});}html+=decoder.decode();}finally{await reader.cancel().catch(()=>{});}
        value=(city==="spb"?parseSpbCommitteeCalendar:parseMoscowSportCalendar)(html,unavailable.checkedAt);
      }catch{/* No retry, stale schedules or invented empty calendar. */}
      localCache={value,expires:clock()+(value.status==='partial'?TTL:FAIL_TTL)};
      return value;
    })();
    try{return await localPending;}finally{localPending=null;}
  };
}
export const loadCommitteeCalendar=createCommitteeCalendarLoader(fetch);

export const loadMoscowSportCalendar=createCommitteeCalendarLoader(fetch,Date.now,"moscow");
