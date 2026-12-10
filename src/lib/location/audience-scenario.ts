import {AUDIENCE_SEGMENTS,DEFAULT_TARGET_MIX,isAudienceMix,type AudienceMix,type AudienceSegment} from './temporal-demand';
import type {MagnetItem} from './types';
const categories:Record<AudienceSegment,readonly string[]>={corporate:['business','convention'],family:['hospital','specializedMedicalAnchor'],students:['university'],tourists:['attraction','entertainment','stadium']};
export type AudienceEvidence=Record<AudienceSegment,MagnetItem[]>;
export function audienceCandidates(magnets:readonly MagnetItem[]):AudienceEvidence{
  const result={} as AudienceEvidence;
  for(const key of AUDIENCE_SEGMENTS){
    const seen=new Set<string>();
    result[key]=magnets.filter(m=>categories[key].includes(m.categoryId)&&m.strengthClass!=='weak'&&Number.isFinite(m.distance)&&m.distance>=0&&m.distance<=10000&&m.name.trim())
      .sort((a,b)=>a.distance-b.distance||a.name.localeCompare(b.name)).filter(m=>{const id=m.categoryId+'|'+m.name.trim().toLowerCase()+'|'+m.lat.toFixed(5)+'|'+m.lon.toFixed(5);if(seen.has(id))return false;seen.add(id);return true;});
  }
  return result;
}
/** Product policy for exploring an address. Not a forecast of guest proportions,
 * and not a substitute for verified local bookings or beach classification. */
export function suggestAudienceStrategy(magnets:readonly MagnetItem[]){
  const evidence=audienceCandidates(magnets);
  const supported=AUDIENCE_SEGMENTS.filter(k=>evidence[k].length>0);
  const recurring=supported.filter(k=>k!=='tourists');
  if(!recurring.length)return {mix:{...DEFAULT_TARGET_MIX},evidence,status:'insufficient_recurring_evidence' as const};
  const weights=Object.fromEntries(AUDIENCE_SEGMENTS.map(k=>[k,supported.includes(k)?DEFAULT_TARGET_MIX[k]:0])) as AudienceMix;
  const total=AUDIENCE_SEGMENTS.reduce((sum,k)=>sum+weights[k],0);
  let allocated=0;
  const mix={corporate:0,family:0,students:0,tourists:0};
  supported.forEach((key,i)=>{mix[key]=i===supported.length-1?100-allocated:Math.floor(weights[key]/total*100);allocated+=mix[key];});
  return {mix,evidence,status:'preliminary_evidence_guided_strategy' as const};
}
export function changeAudienceShare(mix:AudienceMix,key:AudienceSegment,value:number):AudienceMix{
  if(!isAudienceMix(mix)||!AUDIENCE_SEGMENTS.includes(key)||!Number.isInteger(value)||value<0||value>100)throw new Error('invalid_audience_share');
  const rest=AUDIENCE_SEGMENTS.filter(k=>k!==key),oldSum=100-mix[key],remaining=100-value;
  const raw=rest.map(k=>({key:k,n:oldSum?mix[k]/oldSum*remaining:remaining/rest.length}));
  const next={...mix,[key]:value};
  raw.forEach(r=>next[r.key]=Math.floor(r.n));
  let remainder=remaining-rest.reduce((s,k)=>s+next[k],0);
  raw.sort((a,b)=>(b.n-Math.floor(b.n))-(a.n-Math.floor(a.n)));
  for(const r of raw){if(remainder<=0)break;next[r.key]++;remainder--;}
  return next;
}
export function targetEvidenceSummary(mix:AudienceMix,evidence:AudienceEvidence){
  if(!isAudienceMix(mix))throw new Error('invalid_audience_mix');
  return {supportedTargetShare:AUDIENCE_SEGMENTS.reduce((s,k)=>s+(evidence[k].length?mix[k]:0),0),touristTargetShare:mix.tourists,monthlySeasonality:null,revpar:null};
}
