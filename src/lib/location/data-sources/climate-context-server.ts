import 'server-only';
import {climatePoint,climateUrl,parseClimate,type ClimateProfile} from './climate-context';
export function createClimateLoader(fetcher:typeof fetch,clock=Date.now){
 const cache=new Map<string,{expires:number,value:ClimateProfile|null}>();
 const pending=new Map<string,Promise<ClimateProfile|null>>();
 let lastRequest=-Infinity;
 return async(lat:number,lon:number)=>{
   const p=climatePoint(lat,lon);if(!p)return null;
   const key=p.lat+','+p.lon,now=clock(),old=cache.get(key);
   if(old&&old.expires>now)return old.value;
   if(pending.has(key))return pending.get(key)!;
   // Global per-process throttle and bounded cache. No retry on provider error.
   if(pending.size>=1||now-lastRequest<10000)return null;
   lastRequest=now;
   const request=(async()=>{
    let value:ClimateProfile|null=null;
    try{
     const r=await fetcher(climateUrl(p),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{'Accept':'application/json','User-Agent':'ASI-Global-Location/1.0'}});
     if(!r.ok||!r.body||!r.headers.get('content-type')?.includes('application/json'))throw Error('climate_unavailable');
     const reader=r.body.getReader(),decoder=new TextDecoder();let size=0,body='';
     try{for(;;){const c=await reader.read();if(c.done)break;size+=c.value.byteLength;if(size>65536)throw Error('too_large');body+=decoder.decode(c.value,{stream:true});}body+=decoder.decode();}finally{await reader.cancel().catch(()=>{});}
     value=parseClimate(JSON.parse(body),p,new Date(now).toISOString());
    }catch{}
    if(cache.size>=128&&!cache.has(key))cache.delete(cache.keys().next().value!);
    cache.set(key,{value,expires:clock()+(value?30*86400000:15*60000)});
    return value;
   })();
   pending.set(key,request);try{return await request;}finally{pending.delete(key);}
 };
}
export const loadClimate=createClimateLoader(fetch);
