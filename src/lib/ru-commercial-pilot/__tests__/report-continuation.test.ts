import { describe, expect, it, vi } from 'vitest';
import { createMemoryRuCommercialPilotStore } from '../memory-store';
import { createApplicationState, type RuCommercialPilotState } from '../lifecycle';
import { generatePilotReport, decidePilotContinuation, type RuCommercialPilotServiceDeps } from '../service';

const metrics = { bookingRecordsCreated: 7, guestConversationsCreated: 3, guestUserTurns: 12, guestAssistantTurns: 9, guestOperatorTurns: 2 };
const at = new Date('2026-03-16T00:00:00Z');
const start = new Date('2026-03-01T00:00:00Z');
const end = new Date('2026-03-15T00:00:00Z');

async function harness(overrides: Partial<RuCommercialPilotServiceDeps> = {}, status: RuCommercialPilotState['status'] = 'pilot_completed') {
  const store = createMemoryRuCommercialPilotStore();
  const state = createApplicationState('a','p');
  state.status = status;
  state.timestamps = { ...state.timestamps, readyAt: start, pilotStartedAt: start, pilotEndsAt: end, pilotCompletedAt: end };
  await store.upsertIfAbsent(state);
  const probe = vi.fn(async () => metrics);
  const deps: RuCommercialPilotServiceDeps = {
    store, ownsProperty: async (account,property) => account === 'a' && property === 'p',
    isReadinessSatisfied: async () => true, now: () => at, readPilotMetrics: probe, ...overrides,
  };
  return { deps, store, probe };
}
describe('14-day RU pilot report and continuation', () => {
  it('stores the exact scoped snapshot and makes repeated generation idempotent', async () => {
    const h = await harness();
    const first = await generatePilotReport(h.deps,'a','p');
    expect(first).toMatchObject({ ok: true, changed: true, state: { status: 'report_ready', report: {
      accountId: 'a', propertyId: 'p', windowStart: start.toISOString(), windowEnd: end.toISOString(),
      generatedAt: at.toISOString(), metrics,
    } } });
    expect(h.probe).toHaveBeenCalledWith({ accountId:'a',propertyId:'p',start:start.toISOString(),end:end.toISOString() });
    expect(await h.store.get('a','p')).toMatchObject({ status:'report_ready', report:{ metrics } });
    expect(await generatePilotReport(h.deps,'a','p')).toMatchObject({ ok:true, changed:false });
    expect(h.probe).toHaveBeenCalledOnce();
  });
  it('cannot generate before completion or for a different property', async () => {
    const h = await harness({},'pilot_active');
    expect(await generatePilotReport(h.deps,'a','p')).toEqual({ ok:false, reason:'pilot_not_completed' });
    expect(await generatePilotReport(h.deps,'a','other')).toEqual({ ok:false, reason:'property_not_owned_by_account' });
    expect(h.probe).not.toHaveBeenCalled();
  });
  it('does not turn a failed metrics query into zero or a ready report', async () => {
    const h = await harness({ readPilotMetrics: async () => { throw new Error('offline'); } });
    expect(await generatePilotReport(h.deps,'a','p')).toEqual({ ok:false, reason:'pilot_report_metrics_unavailable' });
    expect(await h.store.get('a','p')).toMatchObject({ status:'pilot_completed' });
  });
  it('rejects invalid counts', async () => {
    const h = await harness({ readPilotMetrics: async () => ({ ...metrics, guestUserTurns: -1 }) });
    expect(await generatePilotReport(h.deps,'a','p')).toEqual({ ok:false, reason:'pilot_report_metrics_unavailable' });
  });
  it('does not continue on a client decision alone without verified entitlement', async () => {
    const h = await harness();
    await generatePilotReport(h.deps,'a','p');
    expect(await decidePilotContinuation(h.deps,'a','p','continued')).toEqual({ ok:false, reason:'continuation_entitlement_unverified' });
    expect(await h.store.get('a','p')).toMatchObject({ status:'report_ready' });
  });
  it('allows the pure continuation transition only with a server-confirmed entitlement', async () => {
    const verified = vi.fn(async () => true);
    const h = await harness({ hasContinuationEntitlement: verified });
    await generatePilotReport(h.deps,'a','p');
    expect(await decidePilotContinuation(h.deps,'a','p','continued')).toMatchObject({ ok:true, changed:true, state:{ status:'continued', timestamps:{ continuationDecidedAt:at } } });
    expect(verified).toHaveBeenCalledWith('a','p');
    expect(await decidePilotContinuation(h.deps,'a','p','continued')).toMatchObject({ ok:true, changed:false });
    expect(verified).toHaveBeenCalledOnce();
  });
  it('allows explicit stop without payment entitlement and prevents reversal', async () => {
    const h = await harness();
    await generatePilotReport(h.deps,'a','p');
    expect(await decidePilotContinuation(h.deps,'a','p','stopped')).toMatchObject({ ok:true, changed:true, state:{ status:'stopped' } });
    expect(await decidePilotContinuation(h.deps,'a','p','stopped')).toMatchObject({ ok:true, changed:false });
    expect(await decidePilotContinuation(h.deps,'a','p','continued')).toEqual({ ok:false, reason:'pilot_report_not_ready_or_decision_final' });
  });
  it('does not skip report generation even when a paid entitlement probe returns true', async () => {
    const h = await harness({ hasContinuationEntitlement: async () => true });
    expect(await decidePilotContinuation(h.deps,'a','p','continued')).toEqual({ ok:false, reason:'pilot_report_not_ready_or_decision_final' });
  });
  it('fails closed if a legacy report_ready row has no report snapshot', async () => {
    const h = await harness({},'report_ready');
    expect(await generatePilotReport(h.deps,'a','p')).toEqual({ ok:false, reason:'pilot_report_missing_or_invalid' });
    expect(await decidePilotContinuation(h.deps,'a','p','stopped')).toEqual({ ok:false, reason:'pilot_report_missing_or_invalid' });
  });
});
