import {describe,it,expect} from 'vitest';
import {deriveRegionalSeasonality,buildSeasonalContext,type RegionalNightSeries} from '../seasonal-context';
import {DEFAULT_TARGET_MIX} from '../temporal-demand';
import type {CityCalendar} from '../data-sources/city-event-calendar';
const s:RegionalNightSeries={regionId:'spb',sourceUrl:'https://rosstat.gov.ru/statistics/turizm',indicator:'collective_accommodation_person_nights',unit:'person_nights',methodologyId:'fixture-comparable-definition',year:2024,months:Array.from({length:12},(_,i)=>new Date(Date.UTC(2024,i+1,0)).getUTCDate()*100)};
describe('seasonal evidence context',()=>{
 it('normalizes daily rather than raw monthly totals and preserves scope',()=>{
 const b={...s,year:2025,months:Array.from({length:12},(_,i)=>new Date(Date.UTC(2025,i+1,0)).getUTCDate()*200)};
 expect(deriveRegionalSeasonality('spb',[s,b],2025)?.months.every(m=>m.index===100)).toBe(true);
 expect(deriveRegionalSeasonality('spb',[s,{...b,methodologyId:'other'}],2025)).toBeNull();
 expect(deriveRegionalSeasonality('spb',[s,s],2025)).toBeNull();
 expect(deriveRegionalSeasonality('spb',[s,{...b,months:b.months.slice(1)}],2025)).toBeNull();
 expect(deriveRegionalSeasonality('moscow',[s,b],2025)).toBeNull();
 });
 it('keeps climate and calendar independent of price or occupancy',()=>{
 const r=buildSeasonalContext({year:2027,mix:{...DEFAULT_TARGET_MIX},excluded:[],additional:[],climate:null,city:null,regional:null})!;
 expect(r.months).toHaveLength(12);expect(r.months.reduce((a,b)=>a+b.calendarScenarioDays,0)).toBe(118);
 expect(r.forecast).toBeNull();expect(r.annualIncome).toBeNull();expect(r.months[0].announcedCityDays).toBeNull();
 });
 it('counts overlapping events only once and respects calendar overrides',()=>{
 const city:CityCalendar={status:'partial',coverage:'committee_first_page',sourceUrl:'https://visit-petersburg.ru/event/committee/',checkedAt:'2026-12-08T10:00:00Z',events:[{id:'a',name:'A',venue:'V',startsOn:'2026-12-31',endsOn:'2027-01-03',sourceUrl:'https://visit-petersburg.ru/event/a/'},{id:'b',name:'B',venue:'V',startsOn:'2027-01-02',endsOn:'2027-01-04',sourceUrl:'https://visit-petersburg.ru/event/b/'}]};
 const r=buildSeasonalContext({year:2027,mix:{...DEFAULT_TARGET_MIX},excluded:['2027-01-01'],additional:[],climate:null,city,regional:null})!;
 expect(r.months[0].announcedCityDays).toBe(4);expect(r.months[0].overlappingDays).toBe(3);expect(r.forecast).toBeNull();
 });
 it('describes chosen tourist exposure without inferring beach classification',()=>{
 const r=buildSeasonalContext({year:2027,mix:{corporate:0,family:0,students:0,tourists:100},excluded:[],additional:[],climate:null,city:null,regional:null})!;
 expect(r.strategy).toBe('tourism_exposure_review');expect(r.forecast).toBeNull();
 });
});
