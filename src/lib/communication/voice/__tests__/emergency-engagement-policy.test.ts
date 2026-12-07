import {describe,expect,it} from 'vitest';
import {detectDirectVoiceEmergency, emergencyTextFallback, decideGuestEngagement as decide,type GuestEngagementState,type GuestSpendSnapshot} from '../emergency-engagement-policy';
const spend: GuestSpendSnapshot = {healthy:true,enabled:true,globalHold:false,maximumNextCallCost:10,
  sessionAvailable:100,bookingAvailable:100,propertyAvailable:100,accountAvailable:100,dailyAvailable:100,globalAvailable:100,emergencyAvailable:100};
const base: GuestEngagementState = {verifiedScope:true,regularUsedSeconds:0,serviceReserveUsedSeconds:0,
  emergencyUsedSeconds:0,requestedActiveSeconds:15,stopRequested:false,
  incident:{severity:'none',closureConfirmed:false,progress:'actionable',consecutiveNoProgress:0,handoffAccepted:false}};
const service: GuestEngagementState = {...base,regularUsedSeconds:300,incident:{...base.incident,severity:'service'}};
const urgent: GuestEngagementState = {...service,incident:{...base.incident,severity:'urgent_access_or_damage'}};
const safety: GuestEngagementState = {...urgent,incident:{...urgent.incident,severity:'immediate_safety'}};
describe('guest emergency engagement policy',()=>{
  it('uses the ordinary allowance without opening the emergency reserve',()=>{
    expect(decide(base,spend)).toMatchObject({action:'continue_voice',pool:'regular',requestHandoff:false});
  });
  it('opens the service reserve only for an unresolved actionable problem',()=>{
    expect(decide(service,spend)).toMatchObject({pool:'service_reserve',mayRequestReservation:true,remainingSeconds:300});
    expect(decide({...base,regularUsedSeconds:300},spend).action).toBe('conclude');
  });
  it('opens emergency reserve immediately, even before ordinary time is exhausted',()=>{
    expect(decide({...urgent,regularUsedSeconds:0},spend)).toMatchObject({pool:'emergency_reserve',requestHandoff:true});
  });
  it('keeps emergency allowance separate after both other pools are exhausted',()=>{
    expect(decide({...urgent,serviceReserveUsedSeconds:300},spend)).toMatchObject({pool:'emergency_reserve',remainingSeconds:300});
  });
  it('issues immediate safety guidance and handoff even if spending is denied',()=>{
    expect(decide(safety,null)).toMatchObject({action:'text_only',fallback:'immediate_safety_guidance',requestHandoff:true,mayRequestReservation:false});
  });
  it('never waits for identity confirmation to offer basic safety assistance',()=>{
    expect(decide({...safety,verifiedScope:false},spend)).toMatchObject({action:'text_only',fallback:'immediate_safety_guidance',requestHandoff:true,mayRequestReservation:false});
  });
  it('treats uncertain safety conservatively',()=>{
    expect(decide({...urgent,incident:{...urgent.incident,severity:'uncertain_safety'}},null)).toMatchObject({fallback:'immediate_safety_guidance',requestHandoff:true});
  });
  it('denies spend at each independent monetary ceiling including emergency',()=>{
    for(const k of ['sessionAvailable','bookingAvailable','propertyAvailable','accountAvailable','dailyAvailable','globalAvailable','emergencyAvailable'] as const){
      expect(decide(urgent,{...spend,[k]:9})).toMatchObject({action:'text_only',reason:'financial_gate_denied',mayRequestReservation:false,requestHandoff:true});
    }
  });
  it('global HOLD and invalid ledger data cannot be overridden by an incident',()=>{
    for(const b of [null,{...spend,globalHold:true},{...spend,enabled:false},{...spend,healthy:false},
      {...spend,maximumNextCallCost:0},{...spend,globalAvailable:NaN},{...spend,globalHold:undefined}] as (GuestSpendSnapshot|null)[])
      expect(decide(safety,b)).toMatchObject({action:'text_only',mayRequestReservation:false,requestHandoff:true});
  });
  it('does not grant unlimited extensions, even with continuing progress',()=>{
    expect(decide({...urgent,emergencyUsedSeconds:290},spend)).toMatchObject({action:'text_only',reason:'emergency_time_exhausted',remainingSeconds:10,requestHandoff:true});
    expect(decide({...service,serviceReserveUsedSeconds:290},spend)).toMatchObject({action:'text_only',reason:'service_reserve_exhausted',requestHandoff:true});
  });
  it('stops paid conversation when waiting, repeating, unrelated or uncertain',()=>{
    for(const progress of ['waiting','repeat','unrelated','unknown'] as const){
      expect(decide({...safety,incident:{...safety.incident,progress}},spend)).toMatchObject({action:'text_only',requestHandoff:true});
    }
  });
  it('honors no-progress counter despite a favorable latest assessment',()=>{
    expect(decide({...urgent,incident:{...urgent.incident,consecutiveNoProgress:3}},spend)).toMatchObject({action:'text_only',requestHandoff:true});
  });
  it('operator acceptance prevents duplicate handoff but does not close the problem',()=>{
    expect(decide({...urgent,incident:{...urgent.incident,handoffAccepted:true}},spend)).toMatchObject({action:'continue_voice',pool:'emergency_reserve',requestHandoff:false});
  });
  it('does not request a duplicate handoff when the accepted incident exhausts its time',()=>{
    expect(decide({...urgent,emergencyUsedSeconds:300,incident:{...urgent.incident,handoffAccepted:true}},spend)).toMatchObject({action:'text_only',requestHandoff:false,fallback:'urgent_operator_contact'});
  });
  it('concludes on confirmed resolution, not on model optimism',()=>{
    expect(decide({...urgent,incident:{...urgent.incident,closureConfirmed:true}},spend)).toMatchObject({action:'conclude',mayRequestReservation:false,requestHandoff:false});
  });
  it('honors stop without erasing pending safety handoff',()=>{
    expect(decide({...safety,stopRequested:true},spend)).toMatchObject({action:'conclude',mayRequestReservation:false,requestHandoff:true});
  });
  it('fails closed on invalid trusted counters',()=>{
    for(const s of [{...urgent,requestedActiveSeconds:0},{...urgent,emergencyUsedSeconds:-1},
      {...urgent,regularUsedSeconds:NaN},{...urgent,serviceReserveUsedSeconds:301}])
      expect(decide(s,spend)).toMatchObject({action:'text_only',mayRequestReservation:false,requestHandoff:true});
  });
});

describe('direct emergency triage and free copy',()=>{
  it('recognizes concrete RU and EN access and danger reports',()=>{
    for(const text of ['urgent lock failed, cannot get in','Не могу попасть в квартиру','Замок сломался'])
      expect(detectDirectVoiceEmergency(text)).toBe('urgent_access_or_damage');
    for(const text of ['I smell gas','there is a fire','В квартире пахнет газом'])
      expect(detectDirectVoiceEmergency(text)).toBe('immediate_safety');
  });
  it('does not open a reserve from general or hypothetical questions',()=>{
    for(const text of ['where is a restaurant','what if there is a fire','Что делать, если пахнет газом','Как действовать при пожаре'])
      expect(detectDirectVoiceEmergency(text)).toBeNull();
  });
  it('free copy does not claim delivery and directs immediate danger away from waiting',()=>{
    expect(emergencyTextFallback('immediate_safety',false)).toMatch(/Do not wait for ASI/);
    expect(emergencyTextFallback('urgent_access_or_damage',true)).toMatch(/Передача обращения не подтверждена/);
  });
});
