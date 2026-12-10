import {describe,it,expect} from 'vitest';
import {regionalNightContext} from '../data-sources/regional-night-context';
import snapshot from '../data-sources/regional-night-series-62301.json';
describe('normalized EMISS regional source',()=>{
 it('covers 85 official statistical series with three complete years each',()=>{expect(snapshot.regions).toHaveLength(85);expect(new Set(snapshot.regions.map(r=>r.code)).size).toBe(85);for(const r of snapshot.regions){expect(r.years.map(y=>y.year)).toEqual([2023,2024,2025]);expect(r.years.every(y=>y.months.length===12&&y.months.every(n=>n>=0))).toBe(true);}});
 it('resolves exact regional identities and rejects ambiguous locality',()=>{expect(regionalNightContext('Санкт-Петербург')?.regionId).toBe('40000000000');expect(regionalNightContext('Сочи','Краснодарский край')?.regionId).toBe('03000000000');expect(regionalNightContext('Сочи')).toBeNull();expect(regionalNightContext('Москва','Московская область')?.regionId).toBe('46000000000');expect(regionalNightContext('Санкт-Петербургская улица')).toBeNull();});
 it('distinguishes region demand from local occupancy and preserves attribution',()=>{const r=regionalNightContext('Сочи','Краснодарский край')!;expect(r.months[6].index).toBeGreaterThan(r.months[0].index);expect(r.localOccupancy).toBeNull();expect(r.months.every(m=>m.minHistoricalIndex<=m.index&&m.index<=m.maxHistoricalIndex)).toBe(true);expect(r.license).toBe('CC BY 3.0');expect(r.years).toEqual([2023,2024,2025]);});
});
