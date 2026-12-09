import {describe,it,expect} from 'vitest';
import {buildAnalysis,buildRuVziV2Analysis} from '../gravity-scoring';
import {regionalNightContext} from '../data-sources/regional-night-context';
import {buildLocationConclusion} from '../location-conclusion';
import {calculateAnnualScenario,flatAnnualProfile} from '../annual-income-scenario';
import {DEFAULT_TARGET_MIX} from '../temporal-demand';
import {SUTOCHNO_FEED_URL,type LocalOfferSummary} from '../market-offers';
import type {MagnetItem} from '../types';
const now=Date.parse('2026-12-09T08:00:00Z');
const a=()=>buildAnalysis([],59.94,30.32);
const magnet:MagnetItem={name:'Медицинский центр',categoryId:'hospital',categoryLabel:'Медицина',icon:'',lat:59.94,lon:30.32,distance:250,weight:6,permanenceType:'permanent',scopeLevel:'city',strengthClass:'strong',attractionScore:5};
const assumptions={year:2027,mix:{...DEFAULT_TARGET_MIX},profile:null,excluded:[],additional:[],costs:null};
const base=()=>({analysis:a(),mix:{...DEFAULT_TARGET_MIX},radius:3 as const,regional:null,city:null,market:null,annual:calculateAnnualScenario(assumptions),recommendedAnnual:null,now});
const market:LocalOfferSummary={status:'available',sourceUrl:SUTOCHNO_FEED_URL,generationAt:'2026-12-08T00:00:00Z',radiusKm:3,category:'flat',rooms:1,offerCount:10,priceKind:'advertised_daily_rub',priceWindow:{p25Rub:3000,medianRub:4000,p75Rub:5000},occupancyPct:null,adrRub:null,revparRub:null,coverage:'one_platform_eligible_offers'};
describe('automatic location conclusion',()=>{
 it('does not turn absent data into an investment decision or false zero',()=>{const r=buildLocationConclusion(base())!;expect(r).toMatchObject({strategy:'insufficient_recurring_evidence',pricing:null,financial:null,investmentVerdict:'not_established'});});
 it('explains preliminary recurring-demand evidence without claiming actual audience share',()=>{const input=base();input.analysis.magnets=[magnet];const r=buildLocationConclusion(input)!;expect(r.strategy).toBe('test_recurring_demand_strategy');expect(r.segments.find(s=>s.key==='family')).toMatchObject({suggestedShare:100,selectedShare:40,nearest:{name:'Медицинский центр',distanceM:250}});expect(r.investmentVerdict).toBe('not_established');});
 it('blocks stale, insufficient and wrong-radius asking prices',()=>{for(const m of [{...market,generationAt:'2026-12-01T00:00:00Z'},{...market,status:'limited_sample' as const},{...market,radiusKm:10 as const},{...market,priceWindow:{p25Rub:5000,medianRub:4000,p75Rub:3000}}])expect(buildLocationConclusion({...base(),market:m})?.pricing).toBeNull();expect(buildLocationConclusion({...base(),market})?.pricing?.medianRub).toBe(4000);});
 it('uses only explicit beach evidence, not tourist preference or proximity to water',()=>{const input=base();input.mix={corporate:0,family:0,students:0,tourists:100};expect(buildLocationConclusion(input)?.beachDistanceM).toBeNull();input.analysis.seasonalBeachCandidate={source:'osm_natural_beach',distanceM:400};expect(buildLocationConclusion(input)?.beachDistanceM).toBe(400);});
 it('projects a mapped beach as distance evidence without disclosing raw research objects',()=>{
  const analysis=buildRuVziV2Analysis([{type:'node',id:9876,lat:59.941,lon:30.32,tags:{natural:'beach',name:'Test beach'}}],59.94,30.32,{hadProviderFailure:false,verifiedAddress:true});
  expect(analysis.vziV2).toBeUndefined();
  expect(analysis.seasonalBeachCandidate?.source).toBe('osm_natural_beach');
  expect(analysis.seasonalBeachCandidate?.distanceM).toBeGreaterThan(100);
  expect(buildLocationConclusion({...base(),analysis})?.investmentVerdict).toBe('not_established');
 });
 it('uses the real regional history as context only',()=>{
  const regional=regionalNightContext('Сочи','Краснодарский край');
  expect(regional).not.toBeNull();const r=buildLocationConclusion({...base(),regional})!;
  expect(r.season?.highMonth).toBe(7);expect(r.season?.ratio).toBeGreaterThan(3);expect(r.financial).toBeNull();expect(r.investmentVerdict).toBe('not_established');
 });
 it('compares the same explicit assumptions without inventing incremental revenue',()=>{
  const input=base();input.analysis.magnets=[magnet];
  const profile=flatAnnualProfile({adrRub:3000,occupancyPct:60},{adrRub:3000,occupancyPct:60});
  profile.family=Array.from({length:12},()=>({ordinary:{adrRub:4000,occupancyPct:60},special:{adrRub:4000,occupancyPct:60}}));
  const annual=calculateAnnualScenario({...assumptions,profile});
  const recommendedAnnual=calculateAnnualScenario({...assumptions,profile,mix:{corporate:0,family:100,students:0,tourists:0}});
  expect(buildLocationConclusion({...input,annual,recommendedAnnual})?.comparison?.revenueDifferenceRub).toBe(131400);
 });
 it('keeps blocked geographic evidence from suggesting a strategy or prices',()=>{const input=base();input.analysis.magnets=[magnet];input.analysis.vziV2Public={status:'published',score:85,interval:null,labelRu:'legacy',explanationRu:'legacy'};input.analysis.analysisIntegrity={analysisIncomplete:true,scoreBlockedDueToIncompleteData:true,reasons:['test']};expect(buildLocationConclusion({...input,market})).toMatchObject({blocked:true,demandLabel:'Устойчивый спрос: недостаточно данных',strategy:'insufficient_recurring_evidence',pricing:null,investmentVerdict:'not_established'});});
 it('shows conditional economics but never equates them to a verified purchase conclusion',()=>{const annual=calculateAnnualScenario({...assumptions,profile:flatAnnualProfile({adrRub:3000,occupancyPct:60},{adrRub:4000,occupancyPct:60}),costs:{purchaseRub:5000000,initialWorksRub:0,monthlyFixedRub:10000,variablePerSoldNightRub:0,revenueExpensePct:10,targetYieldPct:10}});expect(buildLocationConclusion({...base(),annual})).toMatchObject({financial:{revenueRub:727800},investmentVerdict:'not_established'});});
});
