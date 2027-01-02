import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  // 1. geocode-pipeline
  dadataSuggest: vi.fn(),
  twogisGeocode: vi.fn(),
  googleGeocode: vi.fn(),
  fallbackGeocode: vi.fn(),
  // 2. location-competitors
  getLocalMarketOffers: vi.fn(),
  fetchCompetitorData: vi.fn(),
  // 3. telegram webhook
  claimReceipt: vi.fn(),
  completeReceipt: vi.fn(),
  failReceipt: vi.fn(),
  processUpdate: vi.fn(),
  processVoiceUpdate: vi.fn(),
  ownerMonitorCommand: vi.fn(),
  readOwnerMonitorCommand: vi.fn(),
  verifiedGuestScope: vi.fn(),
  replyToTelegram: vi.fn(),
  sendChatAction: vi.fn(),
  // 4. telegram support-webhook
  processSupportBotUpdate: vi.fn(),
  // 6 & 7. channel-manager routes
  requireOpsAdminSession: vi.fn(),
  requireCrmOperatorSession: vi.fn(),
  getConnectionStatus: vi.fn(),
  resolveScope: vi.fn(),
  assertScopeCurrent: vi.fn(),
  getSession: vi.fn(),
  resolveAccountId: vi.fn(),
  runInitialSync: vi.fn(),
  createAvitoTransport: vi.fn(),
  fetchIcal: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/location/address-providers/suggest-dadata', () => ({ dadataAddressSuggest: h.dadataSuggest }));
vi.mock('@/lib/location/address-providers/geocode-2gis', () => ({ twogisGeocode: h.twogisGeocode }));
vi.mock('@/lib/location/address-providers/geocode-google', () => ({ googleForwardGeocode: h.googleGeocode }));
vi.mock('@/lib/location/providers/geocoding', () => ({ geocodeWithFallback: h.fallbackGeocode }));
vi.mock('@/lib/location/market-offers-server', () => ({ getLocalMarketOffers: h.getLocalMarketOffers }));
vi.mock('@/lib/location/competitors', () => ({ fetchCompetitorData: h.fetchCompetitorData }));
vi.mock('@/lib/communication/telegram-inbound-receipts', () => ({
  claimTelegramInboundReceipt: h.claimReceipt,
  completeTelegramInboundReceipt: h.completeReceipt,
  failTelegramInboundReceipt: h.failReceipt,
}));
vi.mock('@/lib/communication/orchestrator', () => ({ processUpdate: h.processUpdate }));
vi.mock('@/lib/communication/telegram-voice-inbound', () => ({ processTelegramVoiceUpdate: h.processVoiceUpdate }));
vi.mock('@/lib/communication/telegram-owner-monitor', () => ({
  ownerMonitorCommand: h.ownerMonitorCommand,
  readOwnerMonitorCommand: h.readOwnerMonitorCommand,
}));
vi.mock('@/lib/communication/identity-binding', () => ({ verifiedTelegramReceiptGuestScope: h.verifiedGuestScope }));
vi.mock('@/lib/telegram', () => ({ replyToTelegram: h.replyToTelegram, sendTelegramChatAction: h.sendChatAction }));
vi.mock('@/lib/communication/telegram-support-bot', () => ({ processSupportBotUpdate: h.processSupportBotUpdate }));
vi.mock('@/lib/crm/api-auth', () => ({
  requireOpsAdminSession: h.requireOpsAdminSession,
  requireCrmOperatorSession: h.requireCrmOperatorSession,
}));
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, getSession: h.getSession };
});
vi.mock('@/lib/accounts', () => ({ resolveAccountIdForUser: h.resolveAccountId }));
vi.mock('@/lib/booking-ops/channel-manager-access-import', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/booking-ops/channel-manager-access-import')>(),
  getChannelManagerConnectionStatus: h.getConnectionStatus,
}));
vi.mock('@/lib/booking-ops/channel-manager-scope', () => ({
  resolveChannelManagerConnectionScope: h.resolveScope,
  assertChannelManagerConnectionScopeCurrent: h.assertScopeCurrent,
}));
vi.mock('@/lib/booking-ops/channel-manager-live-core', () => ({
  CHANNEL_MANAGER_WRITES_DISABLED_CODE: 'channel_manager_writes_disabled',
  rejectLiveCoreOutboundWrite: vi.fn(async () => { throw new Error('channel_manager_writes_disabled'); }),
  runChannelManagerInitialSync: h.runInitialSync,
  runChannelManagerIncrementalSync: vi.fn(),
  getChannelLiveCoreStatus: vi.fn(),
  hashCursorCheckpoint: vi.fn(() => '0000000000000000'),
  hashCommittedIncrementalCursor: vi.fn(() => '0000000000000000'),
  toSafeIncrementalRunSummary: vi.fn(),
}));
vi.mock('@/lib/booking-ops/channel-manager-avito-http-transport', () => ({
  createAvitoReadTransportForCurrentAccount: h.createAvitoTransport,
}));
vi.mock('@/lib/booking-ops/provider-ingress-676', () => ({ fetchConfiguredIcal676: h.fetchIcal }));

import { geocodePlainAddressForMarket } from '@/lib/location/address-providers/geocode-pipeline';
import { POST as locationCompetitorsPost } from '@/app/api/location-competitors/route';
import { POST as telegramWebhookPost } from '@/app/api/telegram/webhook/route';
import { POST as telegramSupportWebhookPost } from '@/app/api/telegram/support-webhook/route';
import {
  getMinimalProviderIntegrationKitStatus,
  pullAvitoReadOnlyToLiveCore,
  pullSutochnoIcalReadOnlyToLiveCore,
  rejectProviderOutboundWrite,
  runReadOnlyFinancialStatementReconcile,
} from '@/lib/booking-ops/provider-integration-kit';
import { POST as importRunsPost } from '@/app/api/dashboard/channel-manager/import-runs/route';
import { POST as reconciliationPost } from '@/app/api/dashboard/channel-manager/reconciliation/route';
import { getSessionCookieName } from '@/lib/auth';
import { MARIA_CONVERSATION_HREF } from '@/config/strProductShowcase';

const id = (n: string) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const VALID_SECRET = '0123456789abcdef0123456789abcdef';
const SCOPE = {
  connectionId: id('1'),
  accountId: id('2'),
  propertyId: id('3'),
  ownerSetupId: id('4'),
  propertySetupId: id('5'),
};

describe('LAUNCH-09-FINAL: runtime behavioral proofs for all 7 critical files (0 RUB)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...savedEnv, DRY_RUN_TELEGRAM_OUTBOUND: '1' };
    delete process.env.ASI_ALLOW_FOREIGN_SCRAPING_FOR_RU;
    delete process.env.ASI_AVITO_READ_ONLY_PILOT_ENABLED;
    delete process.env.ASI_SUTOCHNO_ICAL_READ_ONLY_ENABLED;
    delete process.env.BOOKING_OPS_AUTOMATION_MODE;
    delete process.env.NEXT_PUBLIC_ASI_QA_RU;
    delete process.env.ASI_SESSION_COOKIE_NAME;
    h.requireOpsAdminSession.mockResolvedValue({ session: { userId: 'ops-1', email: 'ops@example.invalid' } });
    h.getSession.mockResolvedValue({ userId: 'ops-1' });
    h.resolveAccountId.mockResolvedValue(SCOPE.accountId);
    h.resolveScope.mockResolvedValue(SCOPE);
    h.assertScopeCurrent.mockResolvedValue(undefined);
    h.getConnectionStatus.mockResolvedValue({
      id: SCOPE.connectionId,
      provider: 'other',
      sourceId: 'avito',
      providerAccountRef: 'pilot',
      updatedAt: '2027-01-01T10:00:00.000Z',
    });
    h.fallbackGeocode.mockResolvedValue({ result: null, winner: null, attempts: [] });
    h.sendChatAction.mockResolvedValue(undefined);
    h.ownerMonitorCommand.mockReturnValue(null);
    h.verifiedGuestScope.mockResolvedValue(null);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('1. geocode-pipeline.ts: RU executes DaData first and falls back to 2GIS on miss', async () => {
    process.env.DADATA_API_KEY = 'dd-test-key';
    process.env.TWOGIS_CATALOG_API_KEY = 'dg-test-key';
    h.dadataSuggest.mockResolvedValueOnce([{ value: 'Санкт-Петербург, Невский пр., д. 1', lat: '59.936', lon: '30.312' }]);
    const r1 = await geocodePlainAddressForMarket('ru', 'СПб, Невский 1', { maxVariants: 1 });
    expect(r1.winner).toBe('dadata_geocode');
    expect(r1.result?.lat).toBeCloseTo(59.936);
    expect(h.twogisGeocode).not.toHaveBeenCalled();

    h.dadataSuggest.mockResolvedValueOnce([]);
    h.twogisGeocode.mockResolvedValueOnce({ lat: 59.935, lon: 30.315, displayName: '2GIS Hit' });
    const r2 = await geocodePlainAddressForMarket('ru', 'СПб, Невский 2', { maxVariants: 1 });
    expect(r2.winner).toBe('twogis_geocode');
    expect(r2.result?.displayName).toBe('2GIS Hit');
    expect(h.fallbackGeocode).not.toHaveBeenCalled();
  });

  it('2. location-competitors/route.ts: blocks foreign scraping for RU and uses local approved offers', async () => {
    h.getLocalMarketOffers.mockResolvedValueOnce(null);
    const req1 = new NextRequest('http://localhost/api/location-competitors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lat: 59.93, lng: 30.31, address: 'Санкт-Петербург, Невский 1' }),
    });
    const res1 = await locationCompetitorsPost(req1);
    const body1 = await res1.json();
    expect(res1.status).toBe(200);
    expect(body1.scrapingBlockedForRu).toBe(true);
    expect(body1.source).toBe('fallback');
    expect(h.fetchCompetitorData).not.toHaveBeenCalled();

    h.getLocalMarketOffers.mockResolvedValueOnce({
      status: 'available',
      offerCount: 12,
      priceWindow: { p25Rub: 3000, medianRub: 4200, p75Rub: 5500 },
      priceKind: 'nightly',
      generationAt: '2027-01-01T00:00:00Z',
    });
    const req2 = new NextRequest('http://localhost/api/location-competitors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lat: 59.93, lng: 30.31, address: 'Санкт-Петербург, Невский 1' }),
    });
    const res2 = await locationCompetitorsPost(req2);
    const body2 = await res2.json();
    expect(body2.scrapingBlockedForRu).toBe(true);
    expect(body2.avgADR).toBe(4200);
    expect(h.fetchCompetitorData).not.toHaveBeenCalled();
  });

  it('3. telegram/webhook/route.ts: enforces >=24 secret (503), constant-time match (403), and dedup (200 duplicate)', async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = 'too-short';
    const r503 = await telegramWebhookPost(new Request('http://localhost/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'too-short' },
      body: JSON.stringify({ update_id: 1 }),
    }));
    expect(r503.status).toBe(503);
    expect(h.claimReceipt).not.toHaveBeenCalled();

    process.env.TELEGRAM_WEBHOOK_SECRET = VALID_SECRET;
    const r403 = await telegramWebhookPost(new Request('http://localhost/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'wrong-secret-0123456789abcdef012' },
      body: JSON.stringify({ update_id: 1 }),
    }));
    expect(r403.status).toBe(403);
    expect(h.claimReceipt).not.toHaveBeenCalled();

    h.claimReceipt.mockResolvedValueOnce({ action: 'duplicate' });
    const rDup = await telegramWebhookPost(new Request('http://localhost/api/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': VALID_SECRET },
      body: JSON.stringify({ update_id: 77, message: { chat: { id: 123 }, text: 'hi' } }),
    }));
    expect(rDup.status).toBe(200);
    expect(await rDup.json()).toMatchObject({ ok: true, duplicate: true });
    expect(h.processUpdate).not.toHaveBeenCalled();
  });

  it('4. telegram/support-webhook/route.ts: enforces >=24 secret (503) and constant-time match (403)', async () => {
    process.env.TELEGRAM_SUPPORT_WEBHOOK_SECRET = 'short-secret';
    const r503 = await telegramSupportWebhookPost(new Request('http://localhost/api/telegram/support-webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'short-secret' },
      body: JSON.stringify({ update_id: 2 }),
    }));
    expect(r503.status).toBe(503);
    expect(h.processSupportBotUpdate).not.toHaveBeenCalled();

    process.env.TELEGRAM_SUPPORT_WEBHOOK_SECRET = VALID_SECRET;
    const r403 = await telegramSupportWebhookPost(new Request('http://localhost/api/telegram/support-webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'mismatch-0123456789abcdef0123456' },
      body: JSON.stringify({ update_id: 2 }),
    }));
    expect(r403.status).toBe(403);
    expect(h.processSupportBotUpdate).not.toHaveBeenCalled();

    h.processSupportBotUpdate.mockResolvedValueOnce({ outcome: 'replied', intent: 'faq' });
    const r200 = await telegramSupportWebhookPost(new Request('http://localhost/api/telegram/support-webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': VALID_SECRET },
      body: JSON.stringify({ update_id: 3, message: { chat: { id: 55 }, text: 'help' } }),
    }));
    expect(r200.status).toBe(200);
    expect(h.processSupportBotUpdate).toHaveBeenCalledTimes(1);
  });

  it('5. provider-integration-kit.ts: fails closed by default, rejects writes, and enforces read-only kopeck reconcile', async () => {
    const status = getMinimalProviderIntegrationKitStatus(process.env);
    expect(status.paidCalls).toBe(0);
    expect(status.writesDisabled).toBe(true);
    expect(status.safety.shadowPreserved).toBe(true);
    expect(status.safety.avitoReadOnlyEnabled).toBe(false);
    expect(status.safety.sutochnoIcalReadOnlyEnabled).toBe(false);
    expect(status.safety.mvdExternalSendDisabled).toBe(true);

    await expect(rejectProviderOutboundWrite('prices')).rejects.toThrow('channel_manager_writes_disabled');
    await expect(pullAvitoReadOnlyToLiveCore({
      connectionId: SCOPE.connectionId, dateStart: '2027-01-01', dateEnd: '2027-01-05',
    })).rejects.toThrow();
    await expect(pullSutochnoIcalReadOnlyToLiveCore({
      connectionId: SCOPE.connectionId,
    })).rejects.toThrow();

    const asOf = '2027-01-01T12:00:00.000Z';
    const finScope = { accountId: SCOPE.accountId, propertyId: SCOPE.propertyId, channel: 'avito', currency: 'RUB' as const };
    const cov = { ...finScope, asOf, complete: true as const };
    const bad = runReadOnlyFinancialStatementReconcile({
      scope: finScope,
      asOf,
      coverage: { expected: cov, statement: cov, allocation: cov, bank: cov },
      expectedRows: [{ reference: 'B-1', status: 'booked', gross: 1000, commission: 100, refund: 0, dueAt: asOf }],
      statementRows: [{ reference: 'B-1', status: 'booked', gross: 1000, commission: 100, refund: 0, payout: 900, debt: 0 }],
      allocationRows: [{ transferId: 'T-1', amount: 900, parts: [{ reference: 'B-1', amount: 900 }] }],
      bankRows: [{ transferId: 'T-1', amount: 899 }],
    });
    expect(bad).toMatchObject({
      readOnly: true,
      paidCalls: 0,
      ledgerMutated: false,
      payoutsExecuted: 0,
      status: 'review',
      settlementClassification: 'REVIEW_REQUIRED',
    });
  });

  it('6. channel-manager/import-runs/route.ts: blocks closed admission (403) and client binding / icalUrl (400)', async () => {
    const post = (body: Record<string, unknown>) => importRunsPost(new Request('http://localhost/api/dashboard/channel-manager/import-runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));

    const rAvitoClosed = await post({ action: 'run_avito_readonly_pull', connectionId: SCOPE.connectionId, dateStart: '2027-01-01', dateEnd: '2027-01-05' });
    expect(rAvitoClosed.status).toBe(403);
    expect(await rAvitoClosed.json()).toMatchObject({ code: 'avito_read_admission_closed' });

    const rAvitoExtra = await post({ action: 'run_avito_readonly_pull', connectionId: SCOPE.connectionId, dateStart: '2027-01-01', dateEnd: '2027-01-05', itemId: 101 });
    expect(rAvitoExtra.status).toBe(400);
    expect(await rAvitoExtra.json()).toMatchObject({ code: 'provider_client_binding_forbidden' });

    const rIcalClosed = await post({ action: 'run_sutochno_ical_readonly_pull', connectionId: SCOPE.connectionId });
    expect(rIcalClosed.status).toBe(403);
    expect(await rIcalClosed.json()).toMatchObject({ code: 'sutochno_ical_read_admission_closed' });

    const rIcalClientUrl = await post({ action: 'run_sutochno_ical_readonly_pull', connectionId: SCOPE.connectionId, icalUrl: 'https://evil.example/a.ics' });
    expect(rIcalClientUrl.status).toBe(400);
    expect(await rIcalClientUrl.json()).toMatchObject({ code: 'provider_client_binding_forbidden' });
  });

  it('7. channel-manager/reconciliation/route.ts: rejects client scope (400) and executes server-scoped read-only reconcile (200)', async () => {
    const post = (body: Record<string, unknown>) => reconciliationPost(new Request('http://localhost/api/dashboard/channel-manager/reconciliation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));

    const rClientScope = await post({
      action: 'preview_financial_statement_reconcile',
      connectionId: SCOPE.connectionId,
      accountId: id('9'),
    });
    expect(rClientScope.status).toBe(400);

    const rExtraField = await post({
      action: 'preview_financial_statement_reconcile',
      connectionId: SCOPE.connectionId,
      scope: { accountId: id('9') },
    });
    expect(rExtraField.status).toBe(400);
    expect(await rExtraField.json()).toMatchObject({ code: 'statement_client_scope_forbidden' });

    const asOf = '2027-01-01T12:00:00.000Z';
    const cov = { accountId: SCOPE.accountId, propertyId: SCOPE.propertyId, channel: 'avito', currency: 'RUB', asOf, complete: true };
    const rOk = await post({
      action: 'preview_financial_statement_reconcile',
      connectionId: SCOPE.connectionId,
      asOf,
      coverage: { expected: cov, statement: cov, allocation: cov, bank: cov },
      expectedRows: [{ reference: 'B-1', status: 'booked', gross: 1000, commission: 100, refund: 0, dueAt: asOf }],
      statementRows: [{ reference: 'B-1', status: 'booked', gross: 1000, commission: 100, refund: 0, payout: 900, debt: 0 }],
      allocationRows: [{ transferId: 'T-1', amount: 900, parts: [{ reference: 'B-1', amount: 900 }] }],
      bankRows: [{ transferId: 'T-1', amount: 900 }],
    });
    expect(rOk.status).toBe(200);
    const body = await rOk.json();
    expect(body.ok).toBe(true);
    expect(body.report).toMatchObject({ readOnly: true, paidCalls: 0, ledgerMutated: false, payoutsExecuted: 0 });
  });

  it('8. Consolidated auth cookie isolation & zero Tailscale hardcode', () => {
    expect(getSessionCookieName({})).toBe('asi_session');
    expect(getSessionCookieName({ NEXT_PUBLIC_ASI_QA_RU: '1' })).toBe('__Host-asi_cab01');
    expect(getSessionCookieName({ ASI_SESSION_COOKIE_NAME: 'custom_qa' })).toBe('custom_qa');
    expect(MARIA_CONVERSATION_HREF).not.toContain('tail2807c3');
    expect(MARIA_CONVERSATION_HREF).not.toContain('asi-qa-01');
  });
});
