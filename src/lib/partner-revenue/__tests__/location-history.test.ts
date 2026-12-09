import {describe,it,expect} from 'vitest';
import {deriveLocationHistoricalBaseline} from '../location-history';
const now=Date.parse('2026-12-08T17:00:00Z');
const one={stayDate:'2026-12-01',observedAt:'2026-12-03T10:00:00Z',source:'partner_supplied' as const,currency:'RUB',availableInventory:2,soldInventory:1,realizedRoomRevenue:3000};
const calc=(observations:Parameters<typeof deriveLocationHistoricalBaseline>[0]['observations'])=>deriveLocationHistoricalBaseline({observations,year:2026,completedThrough:'2026-12-06',now});
describe('Location owner historical baseline',()=>{
 it('weights denominators and keeps missing nights unknown',()=>{
  const r=calc([one,{...one,stayDate:'2026-12-02',availableInventory:3,soldInventory:3,realizedRoomRevenue:12000}]);
  expect(r).toMatchObject({status:'partner_reported_history',observedDays:2,availableNights:5,soldNights:4,revenueRub:15000,occupancyPct:80,adrRub:3750,revparRub:3000,expectedDays:340,missingDays:338,annualForecast:null,settlementVerified:false,marketRepresentative:false});
  expect(r.months[0].revenueRub).toBeNull();
 });
 it('rejects future, synthetic, different currency, pre-stay snapshots and impossible revenue',()=>{
  const r=calc([{...one,source:'synthetic_demo'},{...one,currency:'USD'},{...one,stayDate:'2026-12-09'},{...one,observedAt:'2026-11-30T00:00:00Z'},{...one,soldInventory:0}]);
  expect(r).toMatchObject({status:'insufficient_data',excludedRows:5,occupancyPct:null,adrRub:null,revparRub:null});
 });
 it('deduplicates exact rows but excludes contradictory nights',()=>{expect(calc([one,one]).observedDays).toBe(1);expect(calc([one,{...one,realizedRoomRevenue:3500}])).toMatchObject({conflictingDays:1,observedDays:0});});
 it('distinguishes confirmed zero sales from missing data',()=>expect(calc([{...one,soldInventory:0,realizedRoomRevenue:0}])).toMatchObject({occupancyPct:0,adrRub:null,revparRub:0}));
 it('refuses future cutoff',()=>expect(()=>deriveLocationHistoricalBaseline({observations:[],year:2026,completedThrough:'2026-12-08',now})).toThrow());
});
