import { describe, expect, it } from 'vitest';
import { decidePublicOnboarding, type OnboardingState, type SpendSnapshot } from '../adaptive-onboarding-policy';
const good: SpendSnapshot = { healthy: true, enabled: true, sessionAvailable: 100, dailyAvailable: 500, proposedMaximumCost: 10 };
const base: OnboardingState = { activeSeconds: 30, nonproductiveSeconds: 10, consecutiveNoProgress: 0,
  grantedActiveSeconds: 60, assessment: {kind:'profile_progress', appliedFieldCount: 2, newRelevantQuestion:false} };
describe('adaptive public voice onboarding', () => {
  it('continues a productive conversation with a property owner', () => {
    expect(decidePublicOnboarding(base,good)).toMatchObject({ action:'continue', mayRequestReservation:true });
  });
  it('extends at the initial minute based on real profile progress, regardless of ownership', () => {
    expect(decidePublicOnboarding({...base, activeSeconds:60},good)).toMatchObject({action:'continue',reason:'productive_extension',grantedActiveSeconds:120});
  });
  it('does not require private details in order to discuss privacy or prices', () => {
    for(const kind of ['trust_question','product_question'] as const) {
      expect(decidePublicOnboarding({...base,activeSeconds:60,assessment:{kind,appliedFieldCount:0,newRelevantQuestion:true}},good)).toMatchObject({action:'continue',grantedActiveSeconds:120});
    }
  });
  it('does not extend based merely on the model claiming productivity', () => {
    expect(decidePublicOnboarding({...base,activeSeconds:60,assessment:{kind:'profile_progress',appliedFieldCount:0,newRelevantQuestion:false}},good)).toMatchObject({action:'show_catalog',mayRequestReservation:false});
  });
  it('redirects repetitive questions before ending the demo', () => {
    expect(decidePublicOnboarding({...base,consecutiveNoProgress:3,assessment:{kind:'repeat',appliedFieldCount:0,newRelevantQuestion:false}},good)).toMatchObject({action:'redirect'});
  });
  it('does not count the entire productive conversation as idle demonstration', () => {
    expect(decidePublicOnboarding({...base,activeSeconds:300,grantedActiveSeconds:360,nonproductiveSeconds:20},good)).toMatchObject({action:'continue'});
  });
  it('ends a spent nonproductive demo even if the topic is business', () => {
    expect(decidePublicOnboarding({...base,activeSeconds:180,grantedActiveSeconds:240,nonproductiveSeconds:60,assessment:{kind:'general',appliedFieldCount:0,newRelevantQuestion:false}},good)).toMatchObject({action:'show_catalog'});
  });
  it('does not permit a semantic extension to override financial limits', () => {
    for(const spend of [null, {...good,healthy:false}, {...good,enabled:false}, {...good,sessionAvailable:9},
      {...good,dailyAvailable:9}, {...good,proposedMaximumCost:0}, {...good,proposedMaximumCost:NaN}]) {
      expect(decidePublicOnboarding({...base,activeSeconds:60},spend)).toMatchObject({action:'text_only',mayRequestReservation:false});
    }
  });
  it('does not increase money limits when extending time', () => {
    const snapshot={...good};
    decidePublicOnboarding({...base,activeSeconds:60},snapshot);
    expect(snapshot).toEqual(good);
  });
  it('offers registration at the anonymous safety ceiling, without paid generation', () => {
    expect(decidePublicOnboarding({...base,activeSeconds:900,grantedActiveSeconds:900},good)).toMatchObject({action:'offer_registration',mayRequestReservation:false});
    expect(decidePublicOnboarding({...base,activeSeconds:890,grantedActiveSeconds:900},good).grantedActiveSeconds).toBe(900);
  });
  it('respects explicit user refusal or completion', () => {
    for(const kind of ['finished','declined'] as const)
      expect(decidePublicOnboarding({...base,assessment:{kind,appliedFieldCount:0,newRelevantQuestion:false}},good)).toMatchObject({action:'show_catalog',mayRequestReservation:false});
  });
  it('rejects invalid counters and implausible profile changes', () => {
    for(const state of [{...base,activeSeconds:NaN}, {...base,nonproductiveSeconds:31}, {...base,grantedActiveSeconds:901},
      {...base,assessment:{...base.assessment,appliedFieldCount:99}}])
      expect(decidePublicOnboarding(state,good)).toMatchObject({action:'text_only',mayRequestReservation:false});
  });
});
