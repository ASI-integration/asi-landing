export const CLIMATE_SOURCE='https://power.larc.nasa.gov';
const MONTHS=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'] as const;
export type ClimatePoint={lat:number;lon:number};
export type ClimateProfile={kind:'climate_normal';period:'1991-2020';sourceUrl:string;version:string;observedAt:string;point:ClimatePoint;months:{month:number;temperatureC:number;precipitationMmDay:number}[]};
const valid=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
export function climatePoint(lat:number,lon:number):ClimatePoint|null{
 if(!valid(lat,-90,90)||!valid(lon,-180,180))return null;
 // Limit coordinate precision; the underlying MERRA-2 grid is regional.
 return {lat:Math.round(lat*2)/2,lon:Math.round(lon*2)/2};
}
export function climateUrl(point:ClimatePoint){
 return CLIMATE_SOURCE+'/api/temporal/climatology/point?'+new URLSearchParams({parameters:'T2M,PRECTOTCORR',community:'RE',latitude:String(point.lat),longitude:String(point.lon),format:'JSON',start:'1991',end:'2020'});
}
export function parseClimate(value:unknown,point:ClimatePoint,observedAt:string):ClimateProfile|null{
 if(!value||typeof value!=='object')return null;
 const x=value as {header?:{api?:{version?:unknown};sources?:unknown;range?:unknown};geometry?:{coordinates?:unknown[]};parameters?:{T2M?:{units?:unknown};PRECTOTCORR?:{units?:unknown}};properties?:{parameter?:{T2M?:Record<string,unknown>;PRECTOTCORR?:Record<string,unknown>}}};
 const g=x.geometry?.coordinates,v=x.header?.api?.version;
 if(!Array.isArray(g)||g[0]!==point.lon||g[1]!==point.lat||typeof v!=='string'||!/^v?\d+\.\d+\.\d+$/.test(v)||
 !Array.isArray(x.header?.sources)||!x.header.sources.includes('MERRA2')||typeof x.header.range!=='string'||!x.header.range.includes('January 1991 - December 2020')||
 x.parameters?.T2M?.units!=='C'||x.parameters?.PRECTOTCORR?.units!=='mm/day'||!Number.isFinite(Date.parse(observedAt)))return null;
 const p=x.properties?.parameter;
 const months=[];
 for(const [i,m] of MONTHS.entries()){const t=p?.T2M?.[m],r=p?.PRECTOTCORR?.[m];if(!valid(t,-90,65)||!valid(r,0,500))return null;months.push({month:i+1,temperatureC:t,precipitationMmDay:r});}
 return {kind:'climate_normal',period:'1991-2020',sourceUrl:climateUrl(point),version:v,observedAt,point,months};
}
