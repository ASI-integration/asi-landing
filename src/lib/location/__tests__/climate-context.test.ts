import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {climatePoint,parseClimate} from '../data-sources/climate-context';
import {createClimateLoader} from '../data-sources/climate-context-server';
const p={lat:60,lon:30.5},at='2026-12-08T17:59:29Z',now=Date.parse(at);
const months=Object.fromEntries('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').map(m=>[m,5]));
const raw={header:{api:{version:'v2.10.2'},sources:['MERRA2'],range:'30-year Meteorological and Solar Monthly & Annual Climatologies (January 1991 - December 2020)'},geometry:{coordinates:[30.5,60,30]},parameters:{T2M:{units:'C'},PRECTOTCORR:{units:'mm/day'}},properties:{parameter:{T2M:months,PRECTOTCORR:months}}};
describe('regional climatology',()=>{
 it('rounds coordinates and rejects invalid points',()=>{expect(climatePoint(59.94,30.32)).toEqual(p);expect(climatePoint(91,0)).toBeNull();});
 it('requires complete 12 months and correct source period and units',()=>{expect(parseClimate(raw,p,at)?.months).toHaveLength(12);expect(parseClimate({...raw,header:{...raw.header,range:'wrong'}},p,at)).toBeNull();expect(parseClimate({...raw,geometry:{coordinates:[0,0]}},p,at)).toBeNull();expect(parseClimate({...raw,properties:{parameter:{T2M:{...months,JAN:-999},PRECTOTCORR:months}}},p,at)).toBeNull();});
 it('coalesces requests and throttles arbitrary coordinates',async()=>{const f=vi.fn(async()=>new Response(JSON.stringify(raw),{headers:{'content-type':'application/json'}}));const load=createClimateLoader(f as typeof fetch,()=>now);const a=await Promise.all([load(59.94,30.32),load(60,30.5)]);expect(a[0]).not.toBeNull();expect(a[0]).toEqual(a[1]);expect(await load(55.7,37.6)).toBeNull();expect(f).toHaveBeenCalledTimes(1);});
 it('fails closed on unavailable data',async()=>{const f=vi.fn(async()=>new Response('',{status:403}));expect(await createClimateLoader(f as typeof fetch,()=>now)(60,30.5)).toBeNull();});
});
