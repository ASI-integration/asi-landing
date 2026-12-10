import {describe,it,expect} from 'vitest';
import {suggestAudienceStrategy,changeAudienceShare,targetEvidenceSummary} from '../audience-scenario';
import {DEFAULT_TARGET_MIX,isAudienceMix,AUDIENCE_SEGMENTS} from '../temporal-demand';
import type {MagnetItem} from '../types';
const magnet=(categoryId:string,distance=300):MagnetItem=>({categoryId,categoryLabel:categoryId,icon:'',name:categoryId,lat:59.94,lon:30.3,distance,weight:6,permanenceType:'permanent',scopeLevel:'city',strengthClass:'strong',attractionScore:5});
describe('address audience strategy',()=>{
  it('uses the owner baseline without falsely claiming a recommendation for no recurring evidence',()=>expect(suggestAudienceStrategy([magnet('attraction')])).toMatchObject({status:'insufficient_recurring_evidence',mix:DEFAULT_TARGET_MIX}));
  it('prioritizes supported recurring segments and excludes unrelated metro',()=>{const r=suggestAudienceStrategy([magnet('business'),magnet('hospital'),magnet('metro')]);expect(r.mix).toEqual({corporate:50,family:50,students:0,tourists:0});expect(r.status).toBe('preliminary_evidence_guided_strategy');});
  it('respects distinct student and tourist evidence',()=>{const r=suggestAudienceStrategy([magnet('university'),magnet('attraction')]);expect(r.mix).toEqual({corporate:0,family:0,students:50,tourists:50});});
  it('ignores weak, distant and duplicate magnets',()=>{const r=suggestAudienceStrategy([magnet('business'),magnet('business'),magnet('university',20000),{...magnet('hospital'),strengthClass:'weak'}]);expect(r.evidence.corporate).toHaveLength(1);expect(r.mix.corporate).toBe(100);});
  it('all slider changes sum to 100 and preserve selected value',()=>{for(const key of AUDIENCE_SEGMENTS)for(let v=0;v<=100;v++){const m=changeAudienceShare({...DEFAULT_TARGET_MIX},key,v);expect(isAudienceMix(m)).toBe(true);expect(m[key]).toBe(v);}});
  it('handles moving away from a 100% scenario',()=>{const m=changeAudienceShare({corporate:100,family:0,students:0,tourists:0},'corporate',30);expect(isAudienceMix(m)).toBe(true);expect(m.corporate).toBe(30);});
  it('does not invent seasonal occupancy or revpar from evidence',()=>{const r=suggestAudienceStrategy([magnet('business')]);expect(targetEvidenceSummary({...DEFAULT_TARGET_MIX},r.evidence)).toEqual({supportedTargetShare:40,touristTargetShare:10,monthlySeasonality:null,revpar:null});});
});
