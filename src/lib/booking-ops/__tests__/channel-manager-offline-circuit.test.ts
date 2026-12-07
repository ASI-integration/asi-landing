import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('offline circuit must not call supabase');
    },
    rpc: () => {
      throw new Error('offline circuit must not call supabase rpc');
    },
  },
}));

import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  MANUAL_INCREMENTAL_LIVE_CAPABILITIES,
  MANUAL_LIVE_CAPABILITIES,
  createChannelLiveCoreAdapter,
  rejectLiveCoreOutboundWrite,
} from '../channel-manager-live-core';
import { CHANNEL_PROVIDER_ADAPTERS } from '../channel-manager-access-import';
import {
  ASI_OTA_QUOTA_CANDIDATES,
  assertOtaQuotaNotDeclaredConnected,
  createOtaQuotaAdapter,
  createTransitionalChannelManagerAdapter,
  listUnifiedLiveCoreAdapterCatalog,
  prepareFirstOfficialOtaAdapterDevelopment,
  REAL_API_NOT_CONNECTED_CODE,
  TRANSITIONAL_CHANNEL_MANAGER_SOURCES,
} from '../channel-manager-ota-adapters';
import {
  AsiLiveCoreOfflineCircuit,
  assertLiveCoreSafetyInvariants,
  decideOwnerAction,
  type CircuitBookingEvent,
} from '../channel-manager-offline-circuit';
import { REAL_OTA_PUBLISHING_ENABLED } from '../channel-publishing-preparation';
import {
  __resetIdentityCacheForTests,
  bindVerifiedChannelIdentity,
  createChannelIdentityStore,
  createOrMergeIdentity,
  listIdentityConflicts,
} from '@/lib/communication/identity';

const ACCOUNT = 'acct-cm-phase1';
const PROPERTY = 'prop-cm-phase1';

function booking(partial: Partial<CircuitBookingEvent> & Pick<CircuitBookingEvent, 'externalBookingId' | 'op'>): CircuitBookingEvent {
  return {
    propertyId: PROPERTY,
    checkInDate: '2026-12-10',
    checkOutDate: '2026-12-12',
    status: partial.op === 'cancelled' ? 'cancelled' : 'confirmed',
    changeKind: partial.op === 'cancelled' ? 'cancelled' : partial.op === 'created' ? 'created' : 'updated',
    channel: 'manual',
    guestSafeName: 'Анна',
    guestContactRef: `ref-${partial.externalBookingId}`,
    ...partial,
  };
}

function circuit(ownerMode: 'green' | 'yellow' | 'red' = 'green') {
  return new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY, ownerMode });
}

function delta(checkpoint: string, bookings: Array<Record<string, unknown>>, current: string | null = null) {
  return {
    bookings: bookings.map((item) => ({
      externalBookingId: String(item.externalBookingId),
      externalObjectId: PROPERTY,
      guestSafeName: String(item.guestSafeName ?? 'Гость'),
      guestContactRef: String(item.guestContactRef ?? item.externalBookingId),
      checkInDate: String(item.checkInDate ?? '2026-12-10'),
      checkOutDate: String(item.checkOutDate ?? '2026-12-12'),
      guestCount: 2,
      status: (item.status ?? 'confirmed') as 'confirmed',
      changeKind: (item.changeKind ?? 'created') as 'created',
    })),
    calendar: [],
    pricing: [{
      externalObjectId: PROPERTY,
      date: '2026-12-10',
      availabilityStatus: 'open',
      minStay: 1,
      priceAmount: 4500,
      currency: 'RUB',
    }],
    currentCursor: current ? { stream: 'incremental' as const, checkpoint: current } : null,
    nextCursor: { stream: 'incremental' as const, checkpoint },
    hasMore: false,
  };
}

describe('ASI Channel Manager Live Core offline circuit', () => {
  beforeEach(() => {
    __resetIdentityCacheForTests();
  });

  it('CM-01: initial JSON, incremental create/modify/cancel/restore and replay are idempotent', () => {
    const cm = circuit();
    const created = cm.applyEvent(booking({ externalBookingId: 'b1', op: 'created' }));
    expect(created.accepted).toBe(true);
    expect(cm.applyEvent(booking({ externalBookingId: 'b1', op: 'created' })).replayed).toBe(true);

    const modified = cm.applyEvent(booking({
      externalBookingId: 'b1',
      op: 'updated',
      checkOutDate: '2026-12-13',
      status: 'modified',
    }));
    expect(modified.accepted).toBe(true);
    expect(cm.getBookings()[0]?.checkOutDate).toBe('2026-12-13');

    expect(cm.applyEvent(booking({ externalBookingId: 'b1', op: 'cancelled', status: 'cancelled' })).message).toBe('cancelled');
    expect(cm.getAvailability(PROPERTY, '2026-12-10')).toBe('open');

    const restored = cm.applyEvent(booking({
      externalBookingId: 'b1',
      op: 'restored',
      status: 'confirmed',
      checkOutDate: '2026-12-13',
    }));
    expect(restored.accepted).toBe(true);
    expect(cm.getAvailability(PROPERTY, '2026-12-10')).toBe('booked');

    const first = cm.applyIncrementalBatch(delta('c1', [{
      externalBookingId: 'b2',
      changeKind: 'created',
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-22',
    }]));
    expect(first.every((item) => item.accepted)).toBe(true);
    const replay = cm.applyIncrementalBatch(delta('c1', [{
      externalBookingId: 'b2',
      changeKind: 'created',
      checkInDate: '2026-12-20',
      checkOutDate: '2026-12-22',
    }]));
    expect(replay).toEqual([expect.objectContaining({ replayed: true })]);
  });

  it('CM-02: overlapping bookings are journaled and the second is not stored silently', () => {
    const cm = circuit();
    expect(cm.applyEvent(booking({ externalBookingId: 'keep', op: 'created' })).accepted).toBe(true);
    const clash = cm.applyEvent(booking({
      externalBookingId: 'clash',
      op: 'created',
      checkInDate: '2026-12-11',
      checkOutDate: '2026-12-14',
    }));
    expect(clash.conflict).toBe(true);
    expect(clash.accepted).toBe(false);
    expect(cm.getBookings().map((item) => item.externalBookingId)).toEqual(['keep']);
    expect(cm.getJournal().some((item) => item.code === 'overbooking')).toBe(true);
  });

  it('CM-03: writePrices and writeAvailability stay false and throw writes_disabled', async () => {
    expect(MANUAL_LIVE_CAPABILITIES.writePrices).toBe(false);
    expect(MANUAL_LIVE_CAPABILITIES.writeAvailability).toBe(false);
    expect(MANUAL_INCREMENTAL_LIVE_CAPABILITIES.writePrices).toBe(false);
    const adapter = createChannelLiveCoreAdapter('manual', {
      snapshot: { objects: [], bookings: [], calendar: [], pricing: [] },
    });
    expect(adapter.capabilities.writePrices).toBe(false);
    expect(adapter.capabilities.writeAvailability).toBe(false);
    await expect(adapter.writePrices({ amount: 1 })).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    await expect(adapter.writeAvailability({ date: '2026-12-10' })).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    await expect(rejectLiveCoreOutboundWrite('prices')).rejects.toMatchObject({ code: 'writes_disabled' });
  });

  it('CM-04: dual-run journals external vs ASI diffs and never writes outbound', () => {
    const cm = circuit();
    cm.applyEvent(booking({ externalBookingId: 'b1', op: 'created' }));
    const comparison = cm.dualRunCompare([
      booking({ externalBookingId: 'b1', op: 'created', status: 'modified', checkOutDate: '2026-12-15' }),
      booking({ externalBookingId: 'b-missing', op: 'created' }),
    ]);
    expect(comparison.wroteOutbound).toBe(false);
    expect(comparison.diffs.length).toBeGreaterThan(0);
    expect(cm.getJournal().every((item) => item.wroteOutbound === false)).toBe(true);
    expect(cm.getOutboundWriteCount()).toBe(0);
  });

  it('CM-05: verified import increases guest memory; unverified OTA ref does not read another profile', () => {
    const cm = circuit();
    cm.applyEvent(booking({ externalBookingId: 'stay-1', op: 'created', guestContactRef: 'ota:111' }));
    const linked = cm.linkImportedBookingToGuest({
      bookingId: 'stay-1',
      evidence: {
        telegramId: '10001',
        verifiedPhone: '+79990000001',
        bookingDocumentMatch: true,
        channel: 'manual',
        externalRef: 'ota:111',
      },
    });
    expect(linked.status).toBe('created');
    expect(linked.stayCount).toBe(1);
    expect(cm.getGuestMemory(ACCOUNT, linked.guestId!)?.stayCount).toBe(1);

    const stranger = cm.linkImportedBookingToGuest({
      bookingId: 'stay-1',
      evidence: {
        channel: 'sutochno',
        externalRef: 'ota:someone-else',
        verifiedPhone: '+79990000001',
      },
    });
    expect(stranger.status).toBe('conflict');
    expect(cm.getIdentityConflicts().some((item) => item.reason === 'shared_phone')).toBe(true);
  });

  it('CM-06: bnovo/realtycalendar/travelline adapters never call a network and have no real API', async () => {
    for (const id of TRANSITIONAL_CHANNEL_MANAGER_SOURCES) {
      expect(CHANNEL_PROVIDER_ADAPTERS[id].supports_real_api).toBe(false);
      const adapter = createTransitionalChannelManagerAdapter(id);
      expect(adapter.supportsRealApi).toBe(false);
      expect(adapter.networkCalls).toBe(0);
      await expect(adapter.readBookings()).rejects.toMatchObject({ code: 'real_api_not_connected' });
      await expect(adapter.writePrices()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    }
  });

  it('CM-07: dist_* is not used as the working channel manager', () => {
    const files = [
      'src/lib/booking-ops/channel-manager-offline-circuit.ts',
      'src/lib/booking-ops/channel-manager-ota-adapters.ts',
      'src/lib/booking-ops/channel-manager-live-core.ts',
    ];
    for (const file of files) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/@\/lib\/distribution/);
      expect(source).not.toMatch(/from ['"]\.\.\/distribution/);
    }
  });

  it('CM-08: unified 4–6 OTA catalog stays candidate-only; first real adapter remains blocked', () => {
    assertOtaQuotaNotDeclaredConnected();
    expect(ASI_OTA_QUOTA_CANDIDATES.length).toBeGreaterThanOrEqual(4);
    expect(ASI_OTA_QUOTA_CANDIDATES.length).toBeLessThanOrEqual(6);
    const catalog = listUnifiedLiveCoreAdapterCatalog();
    expect(catalog.every((item) => item.connected === false && item.supportsRealApi === false)).toBe(true);
    expect(createOtaQuotaAdapter('sutochno').connected).toBe(false);
    const safety = assertLiveCoreSafetyInvariants();
    expect(safety.otaCandidatesConnected).toBe(false);
  });

  it('CM-09: stale running recovery never leaves two running syncs', () => {
    const cm = new AsiLiveCoreOfflineCircuit({
      accountId: ACCOUNT,
      propertyId: PROPERTY,
      now: () => '2026-12-04T12:00:00.000Z',
    });
    expect(cm.beginSync().ok).toBe(true);
    expect(cm.beginSync()).toEqual({ ok: false, code: 'sync_already_running' });
    cm.crashSync();
    expect(cm.isRunningSync()).toBe(true);
    expect(cm.recoverStaleSync(Date.parse('2026-12-04T12:00:00.000Z')).running).toBe(true);
    const recovered = cm.recoverStaleSync(Date.parse('2026-12-04T12:31:00.000Z'));
    expect(recovered).toEqual({ recovered: true, running: false });
    expect(cm.beginSync().ok).toBe(true);
  });

  it('CM-10: real OTA publishing and outbound writes stay disabled', async () => {
    expect(REAL_OTA_PUBLISHING_ENABLED).toBe(false);
    const cm = circuit();
    await expect(cm.rejectOutboundWrites()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    expect(cm.getOutboundWriteCount()).toBe(1);
    expect(cm.getNetworkCallCount()).toBe(0);
    expect(assertLiveCoreSafetyInvariants().realOtaPublishingEnabled).toBe(false);
  });

  it('survives process restart from a durable snapshot', () => {
    const cm = circuit();
    cm.applyEvent(booking({ externalBookingId: 'persist', op: 'created' }));
    cm.linkImportedBookingToGuest({
      bookingId: 'persist',
      evidence: { telegramId: '20002', bookingDocumentMatch: true, channel: 'manual', externalRef: 'ref-persist' },
    });
    const snapshot = cm.snapshot();
    const restored = AsiLiveCoreOfflineCircuit.restore(snapshot);
    expect(restored.getBookings()).toHaveLength(1);
    expect(restored.getAvailability(PROPERTY, '2026-12-10')).toBe('booked');
    expect(restored.getGuestMemory(ACCOUNT, snapshot.guestMemory[0].guestId)?.stayCount).toBe(1);
  });

  it('queues events while disconnected and replays them after recovery', () => {
    const cm = circuit();
    cm.disconnect();
    expect(cm.applyEvent(booking({ externalBookingId: 'offline', op: 'created' })).message).toBe('queued_while_disconnected');
    expect(cm.getBookings()).toHaveLength(0);
    cm.reconnect();
    const recovered = cm.recoverAfterDisconnect();
    expect(recovered[0]?.accepted).toBe(true);
    expect(cm.getBookings()).toHaveLength(1);
  });

  it('cutover from a paid CM requires dual-run acceptance and supports rollback', () => {
    const cm = circuit();
    cm.importFromExternalCm([booking({ externalBookingId: 'ext-1', op: 'created', channel: 'bnovo' })]);
    expect(cm.disableExternalCm()).toEqual({ ok: false, code: 'acceptance_required' });
    cm.enterDualRun();
    expect(()=>cm.acceptEquivalence()).toThrow('clean_comparison_required');
    expect(cm.dualRunCompare([]).diffs.length).toBeGreaterThan(0);
    expect(()=>cm.acceptEquivalence()).toThrow('clean_comparison_required');
    expect(cm.dualRunCompare(cm.getBookings()).diffs).toEqual([]);
    cm.acceptEquivalence();
    expect(cm.disableExternalCm()).toEqual({ ok: true });
    expect(cm.getCutoverPhase()).toBe('external_disabled');
    cm.rollbackCutover();
    expect(cm.getCutoverPhase()).toBe('rolled_back');
    expect(cm.getOutboundWriteCount()).toBe(0);
  });

  it('reconciles channel commissions and payouts without writing outbound', () => {
    const cm = circuit();
    cm.applyEvent(booking({
      externalBookingId: 'paid',
      op: 'created',
      channel: 'sutochno',
      grossMinor: 10_000,
      commissionMinor: 1_500,
    }));
    cm.recordPayout({
      channel: 'sutochno',
      bookingId: 'paid',
      grossMinor: 10_000,
      commissionMinor: 1_500,
      payoutMinor: 8_000,
    });
    const payouts = cm.reconcilePayouts();
    expect(payouts.mismatches).toHaveLength(1);
    expect(cm.channelEfficiency()).toEqual([expect.objectContaining({
      channel: 'sutochno',
      bookings: 1,
      nights: 2,
      grossMinor: 10_000,
      commissionMinor: 1_500,
      netMinor: 8_500,
    })]);
    expect(cm.getJournal().every((item) => item.wroteOutbound === false)).toBe(true);
  });

  it('owner green/yellow/red policy escalates exceptions and blocks outbound writes', () => {
    expect(decideOwnerAction('green', 'create')).toBe('auto');
    expect(decideOwnerAction('yellow', 'cancel')).toBe('review');
    expect(decideOwnerAction('red', 'create')).toBe('confirm_required');
    expect(decideOwnerAction('green', 'write_outbound')).toBe('blocked');
    expect(decideOwnerAction('green', 'create', 'overbooking')).toBe('escalate');

    const cm = circuit('red');
    const blocked = cm.applyEvent(booking({ externalBookingId: 'needs-owner', op: 'created' }));
    expect(blocked.message).toBe('confirm_required');
    cm.confirmAction('manual:needs-owner:created:2026-12-10:2026-12-12:confirmed');
    expect(cm.applyEvent(booking({ externalBookingId: 'needs-owner', op: 'created' })).accepted).toBe(true);
  });

  it('does not merge two guests who share a corporate phone', async () => {
    const first = await createOrMergeIdentity({
      channel: 'email',
      externalUserId: 'one@corp.ru',
      phoneNumber: '+74951234567',
      email: 'one@corp.ru',
      receivedAt: new Date(),
    }, 'guest-one');
    const second = await createOrMergeIdentity({
      channel: 'email',
      externalUserId: 'two@corp.ru',
      phoneNumber: '+74951234567',
      email: 'two@corp.ru',
      receivedAt: new Date(),
    }, 'guest-two');
    expect(first.guestId).toBe('guest-one');
    expect(second.guestId).toBe('guest-two');
    expect(listIdentityConflicts().some((item) => item.reason === 'shared_phone')).toBe(true);

    const store = createChannelIdentityStore();
    const a = bindVerifiedChannelIdentity(store, {
      verifiedPhone: '+74951234567',
      bookingDocumentMatch: true,
      channel: 'corporate',
      externalRef: 'emp-a',
    });
    const b = bindVerifiedChannelIdentity(store, {
      verifiedPhone: '+74951234567',
      channel: 'corporate',
      externalRef: 'emp-b',
    });
    expect(a.status).toBe('created');
    expect(b.status).toBe('conflict');
    expect(b.conflict?.reason).toBe('corporate_phone');
  });

  it('rejects lock-code payloads before they reach guest memory', () => {
    const cm = circuit();
    const rejected = cm.applyEvent(booking({
      externalBookingId: 'secret',
      op: 'created',
      guestSafeName: 'код двери: 4581',
    }));
    expect(rejected.message).toBe('forbidden_sensitive_memory_content');
    expect(cm.getBookings()).toHaveLength(0);
  });

  it('CM-11: snapshot restore is stable for bookings, occupancy and journal codes', () => {
    const cm = circuit();
    cm.applyEvent(booking({ externalBookingId: 'stable', op: 'created' }));
    const snapshot = cm.snapshot();
    const restored = AsiLiveCoreOfflineCircuit.restore(snapshot);
    const again = AsiLiveCoreOfflineCircuit.restore(restored.snapshot());
    const compact = (source: AsiLiveCoreOfflineCircuit) => ({
      bookings: source.getBookings(),
      availability: source.snapshot().availability,
      codes: source.getJournal().map((item) => item.code ?? item.kind),
    });
    expect(compact(again)).toEqual(compact(cm));
    expect(again.getAvailability(PROPERTY, '2026-12-10')).toBe('booked');
    expect(again.getOutboundWriteCount()).toBe(0);
  });

  it('CM-12: restore then replay of the same event does not duplicate bookings', () => {
    const cm = circuit();
    cm.applyEvent(booking({ externalBookingId: 'once', op: 'created' }));
    const restored = AsiLiveCoreOfflineCircuit.restore(cm.snapshot());
    expect(restored.applyEvent(booking({ externalBookingId: 'once', op: 'created' })).replayed).toBe(true);
    expect(restored.getBookings()).toHaveLength(1);
    expect(restored.getAvailability(PROPERTY, '2026-12-10')).toBe('booked');
  });

  it('CM-13: guest memory of another account is not readable', () => {
    const cm = circuit();
    cm.applyEvent(booking({ externalBookingId: 'iso', op: 'created' }));
    const linked = cm.linkImportedBookingToGuest({
      bookingId: 'iso',
      evidence: { telegramId: '30003', bookingDocumentMatch: true, channel: 'manual', externalRef: 'ref-iso' },
    });
    expect(cm.getGuestMemory('other-account', linked.guestId!)).toBeNull();
    expect(cm.getGuestMemory(ACCOUNT, linked.guestId!)?.stayCount).toBe(1);
  });

  it('CM-14: occupancy of one property does not block another property in the same account', () => {
    const cm = circuit();
    expect(cm.applyEvent(booking({ externalBookingId: 'p1', op: 'created' })).accepted).toBe(true);
    expect(cm.applyEvent(booking({
      externalBookingId: 'p2',
      op: 'created',
      propertyId: 'prop-cm-other',
    })).accepted).toBe(true);
    expect(cm.getBookings()).toHaveLength(2);
    expect(cm.getAvailability(PROPERTY, '2026-12-10')).toBe('booked');
    expect(cm.getAvailability('prop-cm-other', '2026-12-10')).toBe('booked');
  });

  it('CM-15: direct and corporate bookings stay on the same Live Core, not a second manager', () => {
    const cm = circuit();
    expect(cm.applyEvent(booking({
      externalBookingId: 'corp-1',
      op: 'created',
      channel: 'direct_corporate',
      corporate: true,
    })).accepted).toBe(true);
    expect(createOtaQuotaAdapter('direct_corporate').connected).toBe(false);
    expect(cm.getBookings()).toEqual([expect.objectContaining({
      externalBookingId: 'corp-1',
      channel: 'direct_corporate',
    })]);
    expect(cm.getOutboundWriteCount()).toBe(0);
  });

  it('CM-16: first official OTA adapter development stays blocked without network or writes', async () => {
    const prep = prepareFirstOfficialOtaAdapterDevelopment();
    expect(prep.admission).toBe('blocked');
    expect(prep.liveEnabled).toBe(false);
    expect(prep.selectedCandidateId).toBeNull();
    expect(prep.officialApiRequired).toBe(true);
    expect(prep.scrapingForbidden).toBe(true);
    expect(prep.adapter.connected).toBe(false);
    expect(prep.adapter.supportsRealApi).toBe(false);
    expect(prep.adapter.networkCalls).toBe(0);
    await expect(prep.adapter.writePrices()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    await expect(prep.adapter.readBookings()).rejects.toMatchObject({ code: REAL_API_NOT_CONNECTED_CODE });
  });
});
