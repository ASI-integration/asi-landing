import {describe,it,expect} from 'vitest';
import {calculateAnnualScenario,flatAnnualProfile,type InvestmentCosts} from '../annual-income-scenario';
import {DEFAULT_TARGET_MIX} from '../temporal-demand';
const costs:InvestmentCosts={purchaseRub:5000000,initialWorksRub:500000,monthlyFixedRub:10000,variablePerSoldNightRub:200,revenueExpensePct:10,targetYieldPct:10};
const base={year:2027,mix:{...DEFAULT_TARGET_MIX},profile:flatAnnualProfile({adrRub:3000,occupancyPct:60},{adrRub:4500,occupancyPct:90}),excluded:[],additional:[],costs};
describe('annual scenario',()=>{
  it('uses 365 single inventory nights and calendar transfers',()=>{const r=calculateAnnualScenario(base);expect(r.status).toBe('scenario_only');if(r.status!=='scenario_only')throw Error();expect(r.availableNights).toBe(365);expect(r.expectedSoldNights).toBe(254.4);expect(r.revenueRub).toBe(922500);expect(r.revparRub).toBe(2527.4);expect(r.operatingCashRub).toBe(659370);expect(r.yieldPct).toBe(11.99);expect(r.maxPurchaseRub).toBe(6093700);});
  it('calendar overrides adjust annual numbers once per date',()=>{const r=calculateAnnualScenario({...base,excluded:['2027-01-01'],additional:['2027-02-20','2027-02-20']});const original=calculateAnnualScenario(base);expect(r.status).toBe('scenario_only');expect(original.status).toBe('scenario_only');if(r.status==='scenario_only'&&original.status==='scenario_only'){expect(r.revenueRub).toBe(original.revenueRub);expect(r.monthly[0].revenueRub).toBe(original.monthly[0].revenueRub-2250);expect(r.monthly[1].revenueRub).toBe(original.monthly[1].revenueRub+2250);}});
  it('audience mix changes revenue if explicit segment profiles differ',()=>{const p=flatAnnualProfile({adrRub:3000,occupancyPct:60},{adrRub:4500,occupancyPct:90});p.tourists=Array.from({length:12},(_,i)=>({ordinary:{adrRub:3000,occupancyPct:i===6?100:10},special:{adrRub:3000,occupancyPct:i===6?100:10}}));const a=calculateAnnualScenario({...base,profile:p,mix:{corporate:100,family:0,students:0,tourists:0}}),b=calculateAnnualScenario({...base,profile:p,mix:{corporate:0,family:0,students:0,tourists:100}});expect(a.status).toBe('scenario_only');expect(b.status).toBe('scenario_only');if(a.status==='scenario_only'&&b.status==='scenario_only'){expect(a.revenueRub).toBeGreaterThan(b.revenueRub);expect(b.monthly[6].expectedSoldNights).toBe(31);}});
  it('does not invent missing profiles or costs',()=>{expect(calculateAnnualScenario({...base,profile:null}).status).toBe('missing_market_assumptions');expect(calculateAnnualScenario({...base,costs:null})).toMatchObject({status:'scenario_only',operatingCashRub:null,maxPurchaseRub:null,yieldPct:null});});
  it('rejects invalid shares, prices, year and negative costs',()=>{expect(calculateAnnualScenario({...base,year:2028}).status).toBe('invalid_input');expect(calculateAnnualScenario({...base,costs:{...costs,monthlyFixedRub:-1}}).status).toBe('invalid_input');expect(calculateAnnualScenario({...base,profile:flatAnnualProfile({adrRub:3000,occupancyPct:101},{adrRub:4500,occupancyPct:90})}).status).toBe('missing_market_assumptions');});
  it('does not round a missed yield target into a passed one',()=>{
    const r=calculateAnnualScenario({...base,profile:flatAnnualProfile({adrRub:1000,occupancyPct:100},{adrRub:1000,occupancyPct:100}),costs:{purchaseRub:3651000,initialWorksRub:0,monthlyFixedRub:0,variablePerSoldNightRub:0,revenueExpensePct:0,targetYieldPct:10}});
    expect(r).toMatchObject({status:'scenario_only',yieldPct:10,conclusion:'below_assumed_target'});
  });
  it('does not promise payback from negative annual cash',()=>expect(calculateAnnualScenario({...base,costs:{...costs,monthlyFixedRub:100000}})).toMatchObject({status:'scenario_only',maxPurchaseRub:0,paybackYears:null,conclusion:'below_assumed_target'}));
});

it('rejects a missing month in a sparse profile without throwing',()=>{
 const profile=flatAnnualProfile({adrRub:3000,occupancyPct:60},{adrRub:4500,occupancyPct:90});
 const corporate=[...profile.corporate];delete corporate[5];profile.corporate=corporate;
 expect(calculateAnnualScenario({...base,profile}).status).toBe('missing_market_assumptions');
});
