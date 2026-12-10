import type {LocationAnalysis} from './types';
import {resolveVziV2Public} from './location-score-public';
import {suggestAudienceStrategy,targetEvidenceSummary} from './audience-scenario';
import {AUDIENCE_SEGMENTS,isAudienceMix,type AudienceMix} from './temporal-demand';
import type {RegionalSeasonality} from './seasonal-context';
import type {LocalOfferSummary,MarketRadius} from './market-offers';
import {SUTOCHNO_FEED_URL} from './market-offers';
import type {CityCalendar} from './data-sources/city-event-calendar';
import type {calculateAnnualScenario} from './annual-income-scenario';

export type AnnualResult=ReturnType<typeof calculateAnnualScenario>;
export const SEGMENT_LABELS={corporate:'Деловые гости',family:'Семейные и медицинские поездки',students:'Учебные поездки',tourists:'Туристы'} as const;
const round=(v:number)=>Math.round(v*100)/100;
function currentPriceWindow(m:LocalOfferSummary|null,radius:MarketRadius,now:number){
 if(!m||m.status!=='available'||m.sourceUrl!==SUTOCHNO_FEED_URL||m.coverage!=='one_platform_eligible_offers'||m.priceKind!=='advertised_daily_rub'||m.radiusKm!==radius||!Number.isInteger(m.offerCount)||m.offerCount<5)return null;
 const t=Date.parse(m.generationAt),p=m.priceWindow;
 if(!Number.isFinite(now)||!Number.isFinite(t)||t>now+300000||now-t>72*3600000||!p||![p.p25Rub,p.medianRub,p.p75Rub].every(x=>Number.isFinite(x)&&x>0)||p.p25Rub>p.medianRub||p.medianRub>p.p75Rub)return null;
 return {offerCount:m.offerCount,category:m.category,rooms:m.rooms,radiusKm:m.radiusKm,generationAt:m.generationAt,...p};
}
/** Address-level synthesis of separate evidence layers, not a calibrated forecast.
 * No numerical conversion from sustained demand, regional person nights, or
 * asking prices to realized occupancy. No purchase instruction or paid effects. */
export function buildLocationConclusion(input:{analysis:LocationAnalysis;mix:AudienceMix;radius:MarketRadius;regional:RegionalSeasonality|null;market:LocalOfferSummary|null;city:CityCalendar|null;annual:AnnualResult;recommendedAnnual:AnnualResult|null;now:number}){
 const {analysis,mix,regional,annual}=input;
 if(!isAudienceMix(mix))return null;
 const blocked=Boolean(analysis.analysisIntegrity?.analysisIncomplete||analysis.analysisIntegrity?.scoreBlockedDueToIncompleteData||analysis.locationDecision?.dataIntegrity?.analysisIncomplete||analysis.locationDecision?.dataIntegrity?.scoreBlockedDueToIncompleteData||analysis.locationValidation?.ok===false);
 const recommendation=suggestAudienceStrategy(blocked?[]:analysis.magnets);
 const target=targetEvidenceSummary(mix,recommendation.evidence);
 const segments=AUDIENCE_SEGMENTS.map(k=>({key:k,label:SEGMENT_LABELS[k],selectedShare:mix[k],suggestedShare:recommendation.mix[k],nearest:recommendation.evidence[k][0]?{name:recommendation.evidence[k][0].name,distanceM:Math.round(recommendation.evidence[k][0].distance)}:null}));
 const recurring=segments.filter(s=>s.key!=='tourists'&&s.nearest);
 const demand=blocked?null:resolveVziV2Public(analysis,analysis.locationDecision);
 const sorted=regional?.months.length===12?[...regional.months].filter(m=>Number.isFinite(m.index)&&m.index>=0).sort((a,b)=>a.index-b.index||a.month-b.month):[];
 const season=sorted.length===12?{lowMonth:sorted[0].month,lowIndex:sorted[0].index,highMonth:sorted[11].month,highIndex:sorted[11].index,ratio:sorted[0].index>0?round(sorted[11].index/sorted[0].index):null,years:regional!.years}:null;
 const beach=analysis.seasonalBeachCandidate;
 const beachDistanceM=!blocked&&beach?.source==='osm_natural_beach'&&Number.isFinite(beach.distanceM)&&beach.distanceM>=0?beach.distanceM:null;
 const pricing=blocked?null:currentPriceWindow(input.market,input.radius,input.now);
 const city=input.city?.status==='partial'?{announcedEvents:input.city.events.length,coverage:input.city.coverage}:null;
 const financial=annual.status==='scenario_only'?{revenueRub:annual.revenueRub,revparRub:annual.revparRub,operatingCashRub:annual.operatingCashRub,yieldPct:annual.yieldPct,maxPurchaseRub:annual.maxPurchaseRub,negativeMonths:annual.negativeMonths,conclusion:annual.conclusion}:null;
 const auto=input.recommendedAnnual;
 const comparison=financial&&!blocked&&recommendation.status==='preliminary_evidence_guided_strategy'&&auto?.status==='scenario_only'&&AUDIENCE_SEGMENTS.some(k=>mix[k]!==recommendation.mix[k])?{revenueDifferenceRub:round(auto.revenueRub-financial.revenueRub),cashDifferenceRub:auto.operatingCashRub!==null&&financial.operatingCashRub!==null?round(auto.operatingCashRub-financial.operatingCashRub):null}:null;
 const missing=['local_realized_adr_and_occupancy','segment_level_monthly_history','verified_event_price_effect','acquisition_and_operating_cost_verification','short_term_weather'];
 if(blocked)missing.push('spatial_evidence');
 if(!pricing)missing.push('authorized_current_offer_sample');
 if(!season)missing.push('regional_history');
 if(!city)missing.push('city_calendar');
 return {status:'preliminary_address_assessment' as const,demandLabel:demand?.labelRu??'Устойчивый спрос: недостаточно данных',blocked,segments,recurringCount:recurring.length,supportedTargetShare:target.supportedTargetShare,
   strategy:blocked||!recurring.length?'insufficient_recurring_evidence' as const:'test_recurring_demand_strategy' as const,
   beachDistanceM,touristShare:mix.tourists,season,pricing,city,financial,comparison,missing,investmentVerdict:'not_established' as const};
}
