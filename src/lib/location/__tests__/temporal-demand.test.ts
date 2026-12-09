import { describe,it,expect } from 'vitest';
import { evaluateEventCalendar,compareDayMarket,weatherContext,DEFAULT_TARGET_MIX, type LocationEvent,type DayMarketEvidence } from '../temporal-demand';
const now=Date.parse('2026-12-08T12:00:00Z'), sourceUrl='https://example.test/fixture',observedAt='2026-12-08T10:00:00Z';
const day='2026-12-12';
const event:LocationEvent={occurrenceId:'concert-1',name:'Fixture concert',kind:'concert',venue:{lat:59.94,lon:30.32},status:'scheduled',stayDates:[day],expectedVisitors:10000,nonLocalShare:.3,audienceShare:{corporate:0,family:20,students:10,tourists:70},confidence:.9,sourceUrl,observedAt};
const calc=(events:LocationEvent[],lat=59.94,stayDate=day,targetMix={...DEFAULT_TARGET_MIX})=>evaluateEventCalendar({origin:{lat,lon:30.32},stayDate,targetMix,events,policy:{halfWeightDistanceM:2000,maxDistanceM:10000},now,maxAgeMs:86400000});
describe('temporary event and weather evidence',()=>{
  it('near venue outweighs a distant one without changing permanent score',()=>{
    expect(calc([event]).strongestPressure!).toBeGreaterThan(calc([event],59.98).strongestPressure!);
    expect(calc([event],60.2).events).toEqual([]);
  });
  it('only counts actual stay dates, not all year',()=>{
    expect(calc([event],59.94,'2026-12-13').events).toEqual([]);
    expect(calc([{...event,stayDates:[day,'2026-12-13']}],59.94,'2026-12-13').events).toHaveLength(1);
  });
  it('audience fit, visitors and nonlocal share influence pressure',()=>{
    expect(calc([event],59.94,day,{corporate:0,family:20,students:10,tourists:70}).strongestPressure!).toBeGreaterThan(calc([event]).strongestPressure!);
    expect(calc([{...event,expectedVisitors:1000}]).strongestPressure!).toBeLessThan(calc([event]).strongestPressure!);
    expect(calc([{...event,nonLocalShare:0}]).strongestPressure).toBe(0);
  });
  it('does not double count repeated occurrence',()=>expect(calc([event,event]).events).toHaveLength(1));
  it('does not sum overlapping audiences',()=>expect(calc([event,{...event,occurrenceId:'other'}]).strongestPressure).toBe(calc([event]).strongestPressure));
  it('conflicting cancellation does not produce a positive signal',()=>expect(calc([event,{...event,status:'cancelled'}]).events).toEqual([]));
  it('rejects cancelled, stale and invalid dates',()=>{
    expect(calc([{...event,status:'cancelled'}]).events).toEqual([]);
    expect(calc([{...event,observedAt:'2026-12-01T10:00:00Z'}]).events).toEqual([]);
    expect(calc([{...event,stayDates:[day,'2026-02-31']}]).events).toEqual([]);
  });
  it('unknown attendance cannot invent uplift',()=>{
    const r=calc([{...event,expectedVisitors:null}]);expect(r.events[0].weightedPressure).toBeNull();expect(r.priceUpliftPercent).toBeNull();expect(r.strongestPressure).toBeNull();
  });
  it('no events is not certified absence',()=>expect(calc([])).toMatchObject({strongestPressure:null,coverage:'not_certified'}));
  it('validates audience shares',()=>expect(()=>calc([event],59.94,day,{...DEFAULT_TARGET_MIX,tourists:30})).toThrow());
  const a:DayMarketEvidence={scopeId:'fixture-matched-market',stayDate:'2026-12-01',comparison:'ordinary',availableNights:100,soldNights:60,roomRevenueRub:180000,sourceUrl,observedAt};
  const b:DayMarketEvidence={...a,stayDate:'2026-12-05',comparison:'event_weather',soldNights:90,roomRevenueRub:405000};
  const cmp=(ordinary=a,eventWeather=b)=>compareDayMarket({ordinary,eventWeather,now,maxAgeMs:86400000});
  it('calculates actual ADR, occupancy and RevPAR with correct denominator',()=>expect(cmp()).toMatchObject({ordinary:{adrRub:3000,occupancyPct:60,revparRub:1800},eventWeather:{adrRub:4500,occupancyPct:90,revparRub:4050},revparDifferencePct:125,interpretation:'observed_comparison_not_causal'}));
  it('rejects incompatible scope or impossible inventory',()=>{
    expect(cmp(a,{...b,scopeId:'another'})).toBeNull();expect(cmp(a,{...b,soldNights:101})).toBeNull();
  });
  it('does not treat future stays as realized market data',()=>expect(cmp(a,{...b,stayDate:'2026-12-20'})).toBeNull());
  it('does not divide by zero',()=>expect(cmp({...a,soldNights:0,roomRevenueRub:0})?.revparDifferencePct).toBeNull());
  it('weather distinguishes forecast and observed climate, no fixed markup',()=>{
    const weather={scopeId:'x',stayDate:day,kind:'forecast' as const,temperatureC:5,precipitationProbability:80,sourceUrl,observedAt};
    const args={scopeId:'x',stayDate:day,weather,now,maxAgeMs:86400000};
    expect(weatherContext(args)).toMatchObject({kind:'forecast',temperatureC:5,priceUpliftPercent:null});
    expect(weatherContext({...args,weather:{...weather,scopeId:'y'}})).toBeNull();
    expect(weatherContext({...args,weather:{...weather,kind:'climate_normal'}})?.kind).toBe('climate_normal');
  });
});
