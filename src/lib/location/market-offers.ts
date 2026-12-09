import {haversineMeters} from './geometry';
export const SUTOCHNO_FEED_URL='https://static.sutochno.ru/doc/files/xml/yrl_searchapp.xml';
export const MARKET_RADII=[1,3,5,10] as const;
export type MarketRadius=typeof MARKET_RADII[number];
export type OfferCategory='flat'|'house'|'room';
export type OfferRow=readonly [number,number,number,OfferCategory,number|null];
export type OfferSnapshot={schema:'asi-sutochno-offer-snapshot-v1';sourceUrl:typeof SUTOCHNO_FEED_URL;generationAt:string;coverage:'complete_feed';sourceVerification:'verified_full_http';inputBytes:number;observedAt:string;recordsRead:number;skipped:number;conflictingIds:number;rows:readonly OfferRow[]};
export type MarketQuery={lat:number;lon:number;radiusKm:MarketRadius;category:OfferCategory;rooms:number|null};
const finite=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const integer=(v:unknown,min:number,max:number):v is number=>finite(v,min,max)&&Number.isInteger(v);
const category=(v:unknown):v is OfferCategory=>v==='flat'||v==='house'||v==='room';
export function validateMarketQuery(q:MarketQuery):boolean{return !!q&&finite(q.lat,-90,90)&&finite(q.lon,-180,180)&&MARKET_RADII.includes(q.radiusKm)&&category(q.category)&&(q.rooms===null||integer(q.rooms,0,30));}
export function validateOfferSnapshot(value:unknown,now=Date.now()):OfferSnapshot|null{
  if(!value||typeof value!=='object')return null;
  const s=value as OfferSnapshot,t=Date.parse(s.generationAt);
  if(s.schema!=='asi-sutochno-offer-snapshot-v1'||s.sourceUrl!==SUTOCHNO_FEED_URL||s.coverage!=='complete_feed'||s.sourceVerification!=='verified_full_http'||!integer(s.inputBytes,1,3200000000)||!Number.isFinite(Date.parse(s.observedAt))||Date.parse(s.observedAt)<t||Date.parse(s.observedAt)>now+300000||!Number.isFinite(t)||t>now+300000||now-t>72*3600000||
    !integer(s.recordsRead,1,750000)||!integer(s.skipped,0,s.recordsRead)||!integer(s.conflictingIds,0,s.recordsRead)||!Array.isArray(s.rows)||!s.rows.length||s.rows.length+s.skipped+s.conflictingIds>s.recordsRead)return null;
  if(!s.rows.every(r=>Array.isArray(r)&&r.length===5&&finite(r[0],-90,90)&&finite(r[1],-180,180)&&finite(r[2],.01,1e7)&&category(r[3])&&(r[4]===null||integer(r[4],0,30))))return null;
  return s;
}
function quantile(sorted:readonly number[],p:number){const i=(sorted.length-1)*p,lo=Math.floor(i),hi=Math.ceil(i);return Math.round((sorted[lo]+(sorted[hi]-sorted[lo])*(i-lo))*100)/100;}
export function summarizeLocalOffers(s:OfferSnapshot,q:MarketQuery,now=Date.now()){
  const t=Date.parse(s.generationAt);
  if(!validateMarketQuery(q)||!Number.isFinite(t)||t>now+300000||now-t>72*3600000)return null;
  const r=q.radiusKm*1000,latDelta=r/110000+0.001;
  const prices:number[]=[];
  for(const [lat,lon,price,kind,rooms] of s.rows){
    if(kind!==q.category||(q.rooms!==null&&rooms!==q.rooms)||Math.abs(q.lat-lat)>latDelta)continue;
    if(haversineMeters(q.lat,q.lon,lat,lon)<=r)prices.push(price);
  }
  prices.sort((a,b)=>a-b);
  return {status:prices.length>=5?'available' as const:'limited_sample' as const,
    sourceUrl:SUTOCHNO_FEED_URL,generationAt:s.generationAt,radiusKm:q.radiusKm,category:q.category,rooms:q.rooms,
    offerCount:prices.length,priceKind:'advertised_daily_rub' as const,
    priceWindow:prices.length>=5?{p25Rub:quantile(prices,.25),medianRub:quantile(prices,.5),p75Rub:quantile(prices,.75)}:null,
    occupancyPct:null,adrRub:null,revparRub:null,coverage:'one_platform_eligible_offers' as const};
}
export type LocalOfferSummary=NonNullable<ReturnType<typeof summarizeLocalOffers>>;
