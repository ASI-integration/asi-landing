import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('lifecycle integration must not call supabase');
    },
    rpc: () => {
      throw new Error('lifecycle integration must not call supabase rpc');
    },
  },
}));

import { AsiLiveCoreOfflineCircuit, type CircuitBookingEvent } from '../channel-manager-offline-circuit';
import {
  AsiChannelLifecycleIntegration,
  REAL_SENDS_ENABLED,
} from '../channel-manager-lifecycle-integration';
import {
  RU_MVD_EXTERNAL_SEND_DISABLED,
  assertSealedPayloadNotInGuestMemory,
  evaluateRuMvdApplicability,
} from '../ru-mvd-registration-adapter';
import { REAL_OTA_PUBLISHING_ENABLED } from '../channel-publishing-preparation';

const ACCOUNT = 'acct-cm-lifecycle';
const PROPERTY = 'prop-cm-lifecycle';
const ALT = 'prop-cm-alt';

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

function integration(ownerMode: 'green' | 'yellow' | 'red' = 'green') {
  const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY, ownerMode });
  return new AsiChannelLifecycleIntegration({
    circuit,
    ownerMode,
    staff: [
      { id: 'cleaner-1', name: 'Мария', available: true, propertyIds: [PROPERTY] },
      { id: 'cleaner-2', name: 'Олег', available: true, propertyIds: [PROPERTY] },
    ],
    network: [
      { propertyId: PROPERTY, accountId: ACCOUNT, capacity: 4, label: 'Основной' },
      { propertyId: ALT, accountId: ACCOUNT, capacity: 4, label: 'Резерв' },
    ],
    now: () => '2026-12-04T12:00:00.000Z',
  });
}

describe('ASI Channel Manager lifecycle integration (offline)', () => {
  it('runs booking → readiness → check-in → stay support → checkout → housekeeping without real sends', () => {
    const cm = integration();
    expect(cm.applyChannelEvent(booking({ externalBookingId: 'stay-a', op: 'created' })).accepted).toBe(true);
    expect(cm.applyChannelEvent(booking({
      externalBookingId: 'stay-b',
      op: 'created',
      checkInDate: '2026-12-12',
      checkOutDate: '2026-12-14',
    })).accepted).toBe(true);
    expect(cm.getHousekeeping('stay-a')?.status).toBe('assigned');
    expect(cm.attemptCheckin('stay-a').allowed).toBe(false);

    expect(cm.confirmCleaning('stay-a', 'cleaner-1').confirmedReady).toBe(true);
    const checkin = cm.attemptCheckin('stay-a');
    expect(checkin.allowed).toBe(true);
    expect(checkin.lock.granted).toBe(true);
    expect(checkin.lock.codeStored).toBe(false);
    expect(checkin.communication?.sent).toBe(false);
    expect(checkin.communication?.delivery).toBe('dry_run');

    cm.checkout('stay-a');
    expect(cm.getHousekeeping('stay-b')?.previousBookingId).toBe('stay-a');
    expect(cm.getCommunicationDrafts('stay-a').map((item) => item.eventType)).toEqual(expect.arrayContaining([
      'reservation.created',
      'checkin.ready',
      'stay.checkin_followup',
      'guest.checked_out',
    ]));
    expect(cm.getSentCount()).toBe(0);
    expect(cm.getNetworkCallCount()).toBe(0);
    expect(cm.ownerObserve()).toMatchObject({
      operatingUser: 'asi_executive_loop',
      chessboardUi: false,
      communicationsSent: 0,
      mvdSubmitted: 0,
    });
  });

  it('replans on cancel and date change without duplicate housekeeping tasks', () => {
    const cm = integration();
    cm.applyChannelEvent(booking({ externalBookingId: 'move', op: 'created' }));
    cm.applyChannelEvent(booking({
      externalBookingId: 'move',
      op: 'updated',
      checkInDate: '2026-12-11',
      checkOutDate: '2026-12-13',
      status: 'modified',
    }));
    expect(cm.getHousekeeping('move')?.dueAt).toBe('2026-12-11T12:00:00.000Z');
    cm.applyChannelEvent(booking({ externalBookingId: 'move', op: 'cancelled', status: 'cancelled' }));
    expect(cm.getHousekeeping('move')?.status).toBe('cancelled');
    expect(cm.getCommunicationDrafts('move').some((item) => item.eventType === 'reservation.cancelled')).toBe(true);
    expect(cm.getCommunicationDrafts('move').filter((item) => item.eventType === 'reservation.created')).toHaveLength(1);
  });

  it('invalidates confirmed readiness when dates move, preserving the calendar and one task key', () => {
    const cm = integration();
    cm.applyChannelEvent(booking({ externalBookingId: 'approved-move', op: 'created', channel: 'avito' }));
    const first = cm.confirmCleaning('approved-move', 'cleaner-1');
    const taskId = first.id;
    const moved = cm.applyChannelEvent(booking({ externalBookingId: 'approved-move', op: 'updated',
      channel: 'avito', checkInDate: '2026-12-13', checkOutDate: '2026-12-15', status: 'modified' }));
    expect(moved.accepted).toBe(true);
    expect(cm.circuit.getAvailability(PROPERTY, '2026-12-10')).toBe('open');
    expect(cm.circuit.getAvailability(PROPERTY, '2026-12-13')).toBe('booked');
    expect(cm.getHousekeeping('approved-move')).toMatchObject({ id: taskId, confirmedReady: false });
    expect(cm.getLifecycleGates('approved-move').find(gate => gate.gateKey === 'property_ready')?.status).not.toBe('completed');
    expect(cm.attemptCheckin('approved-move').allowed).toBe(false);
    cm.confirmCleaning('approved-move', 'cleaner-1');
    expect(cm.attemptCheckin('approved-move').allowed).toBe(true);
  });

  it('never grants access after cancellation and reopens readiness only on a valid restore', () => {
    const cm = integration();
    cm.applyChannelEvent(booking({ externalBookingId: 'approved-cancel', op: 'created', channel: 'sutochno' }));
    cm.confirmCleaning('approved-cancel', 'cleaner-1');
    expect(cm.applyChannelEvent(booking({ externalBookingId: 'approved-cancel', op: 'cancelled', channel: 'sutochno' })).accepted).toBe(true);
    expect(cm.circuit.getAvailability(PROPERTY, '2026-12-10')).toBe('open');
    expect(cm.attemptCheckin('approved-cancel')).toMatchObject({ allowed: false, lock: { granted: false }, communication: null });
    expect(() => cm.confirmCleaning('approved-cancel', 'cleaner-1')).toThrow('booking_cancelled');
    expect(cm.applyChannelEvent(booking({ externalBookingId: 'approved-cancel', op: 'restored', channel: 'sutochno', status: 'restored' })).accepted).toBe(true);
    expect(cm.getHousekeeping('approved-cancel')?.confirmedReady).toBe(false);
    expect(cm.getLifecycleGates('approved-cancel').find(gate => gate.gateKey === 'booking_closed')?.status).toBe('pending');
    expect(cm.attemptCheckin('approved-cancel').allowed).toBe(false);
    expect(cm.getSentCount()).toBe(0);
  });

  it('does not treat the property as ready without confirmed cleaning and offers alternative placement', () => {
    const cm = integration();
    cm.applyChannelEvent(booking({ externalBookingId: 'unready', op: 'created' }));
    const attempt = cm.attemptCheckin('unready');
    expect(attempt.allowed).toBe(false);
    expect(attempt.ready).toBe(false);
    expect(attempt.placement).toMatchObject({
      candidatePropertyId: ALT,
      guestConsentRequired: true,
      relocated: false,
      guaranteed: false,
    });
    expect(cm.getLifecycleGates('unready').find((item) => item.gateKey === 'property_ready')?.status).not.toBe('completed');
  });

  it('searches a replacement cleaner when housekeeping is overdue', () => {
    const cm = integration();
    cm.applyChannelEvent(booking({ externalBookingId: 'late-clean', op: 'created' }));
    expect(cm.getHousekeeping('late-clean')?.assignedCleanerId).toBe('cleaner-1');
    const result = cm.markCleaningOverdue('late-clean');
    expect(result.replacement?.id).toBe('cleaner-2');
    expect(cm.getHousekeeping('late-clean')?.assignedCleanerId).toBe('cleaner-2');
    expect(result.placement).toBeNull();
  });

  it('prepares RU MVD drafts only when applicable and never files them', () => {
    const applicable = evaluateRuMvdApplicability({
      jurisdiction: 'RU',
      lodgingKind: 'short_term_dwelling',
      receivingParty: 'individual_host',
      guestStatus: 'foreign_citizen',
      stayNights: 2,
    });
    const notApplicable = evaluateRuMvdApplicability({
      jurisdiction: 'RU',
      lodgingKind: 'short_term_dwelling',
      receivingParty: 'individual_host',
      guestStatus: 'ru_citizen',
      stayNights: 2,
    });
    expect(applicable.applicable).toBe(true);
    expect(notApplicable.applicable).toBe(false);

    const foreign = integration();
    foreign.setStayProfile(PROPERTY, {
      lodgingKind: 'short_term_dwelling',
      receivingParty: 'individual_host',
      jurisdiction: 'RU',
      guestStatus: 'foreign_citizen',
      guestCount: 2,
      language: 'en',
    });
    foreign.applyChannelEvent(booking({ externalBookingId: 'mvd-yes', op: 'created', guestSafeName: 'John' }));
    const packet = foreign.getMvdPacket('mvd-yes');
    expect(packet?.applicable).toBe(true);
    expect(packet?.prepared).toBe(true);
    expect(packet?.submitted).toBe(false);
    expect(packet?.sealed?.storedInGuestMemory).toBe(false);
    expect(() => foreign.trySubmitMvd('mvd-yes')).toThrowError(expect.objectContaining({ code: RU_MVD_EXTERNAL_SEND_DISABLED }));
    const linked=foreign.circuit.linkImportedBookingToGuest({bookingId:'mvd-yes',evidence:{telegramId:'fixture-mvd-guest',channel:'telegram',externalRef:'fixture-mvd-guest'}});
    const memory=foreign.circuit.getGuestMemory(ACCOUNT,linked.guestId!);
    expect(memory).not.toBeNull();
    expect(packet && assertSealedPayloadNotInGuestMemory(JSON.stringify(memory), packet)).toBe(true);

    const citizen = integration();
    citizen.setStayProfile(PROPERTY, {
      lodgingKind: 'short_term_dwelling',
      receivingParty: 'individual_host',
      jurisdiction: 'RU',
      guestStatus: 'ru_citizen',
      guestCount: 2,
      language: 'ru',
    });
    citizen.applyChannelEvent(booking({ externalBookingId: 'mvd-no', op: 'created' }));
    expect(citizen.getMvdPacket('mvd-no')).toMatchObject({ applicable: false, submitted: false, prepared: false });
    expect(citizen.getLifecycleGates('mvd-no').find((item) => item.gateKey === 'mvd_report_submitted')?.status).toBe('skipped');
  });

  it('keeps guest support multilingual in dry-run and uses existing memory after verified identity', () => {
    const cm = integration();
    cm.setStayProfile(PROPERTY, {
      lodgingKind: 'short_term_dwelling',
      receivingParty: 'individual_host',
      jurisdiction: 'RU',
      guestStatus: 'ru_citizen',
      guestCount: 2,
      language: 'zh',
    });
    cm.applyChannelEvent(booking({ externalBookingId: 'mem', op: 'created' }));
    const linked = cm.circuit.linkImportedBookingToGuest({
      bookingId: 'mem',
      evidence: { telegramId: '9001', bookingDocumentMatch: true, channel: 'manual', externalRef: 'ref-mem' },
    });
    expect(linked.stayCount).toBe(1);
    const draft = cm.getCommunicationDrafts('mem')[0];
    expect(draft?.requestedLanguage).toBe('zh');
    expect(draft?.language).toBe('ru');
    expect(draft?.sent).toBe(false);
    expect(REAL_SENDS_ENABLED).toBe(false);
  });

  it('correlates device cascade, never suppresses smoke or water, and does not store lock codes', () => {
    const cm = integration();
    cm.applyChannelEvent(booking({ externalBookingId: 'sensor', op: 'created' }));
    const noiseOnly = cm.ingestDeviceSignal({
      at: '2026-12-10T21:00:00.000Z',
      propertyId: PROPERTY,
      bookingId: 'sensor',
      kind: 'noise',
      value: 40,
    });
    expect(noiseOnly).toHaveLength(0);

    cm.ingestDeviceSignal({
      at: '2026-12-10T21:04:00.000Z',
      propertyId: PROPERTY,
      bookingId: 'sensor',
      kind: 'occupancy',
      value: 8,
    });
    cm.ingestDeviceSignal({
      at: '2026-12-10T21:05:00.000Z',
      propertyId: PROPERTY,
      bookingId: 'sensor',
      kind: 'door',
      value: 1,
    });
    cm.ingestDeviceSignal({
      at: '2026-12-10T21:06:00.000Z',
      propertyId: PROPERTY,
      bookingId: 'sensor',
      kind: 'noise',
      value: 88,
    });
    expect(cm.getIncidents().some((item) => item.type === 'party_suspected')).toBe(true);

    const smoke = cm.ingestDeviceSignal({
      at: '2026-12-10T22:00:00.000Z',
      propertyId: PROPERTY,
      bookingId: 'sensor',
      kind: 'smoke',
      value: 1,
      critical: true,
    });
    expect(smoke[0]?.blockCheckin).toBe(true);
    const water = cm.ingestDeviceSignal({
      at: '2026-12-10T22:01:00.000Z',
      propertyId: PROPERTY,
      bookingId: 'sensor',
      kind: 'water',
      value: 1,
      critical: true,
    });
    expect(water[0]?.blockCheckin).toBe(true);
    expect(cm.getLockIntents().every((item) => item.codeStored === false)).toBe(true);
  });

  it('does not import dist_* or enable OTA/MVD/message side effects', () => {
    const files = [
      'src/lib/booking-ops/channel-manager-lifecycle-integration.ts',
      'src/lib/booking-ops/ru-mvd-registration-adapter.ts',
      'src/lib/booking-ops/channel-manager-offline-circuit.ts',
    ];
    for (const file of files) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/@\/lib\/distribution/);
      expect(source).not.toMatch(/from ['"]\.\.\/distribution/);
    }
    expect(REAL_OTA_PUBLISHING_ENABLED).toBe(false);
    expect(REAL_SENDS_ENABLED).toBe(false);
  });
});

it('never treats verified cleaning as clearance of a critical property incident',()=>{
 const cm=integration();cm.applyChannelEvent(booking({externalBookingId:'smoke-block',op:'created'}));
 cm.confirmCleaning('smoke-block','cleaner-1');
 cm.ingestDeviceSignal({at:'2026-12-10T12:00:00Z',propertyId:PROPERTY,bookingId:'smoke-block',kind:'smoke',value:1,critical:true});
 expect(cm.attemptCheckin('smoke-block')).toMatchObject({allowed:false,lock:{granted:false}});
});
it('does not reuse verified arrival cleaning after checkout',()=>{
 const cm=integration();cm.applyChannelEvent(booking({externalBookingId:'turnover',op:'created'}));
 cm.confirmCleaning('turnover','cleaner-1');
 const task=cm.checkout('turnover');expect(task.confirmedReady).toBe(false);expect(task.status).not.toBe('verified');
});
it('does not mark dry-run check-in instructions as delivered',()=>{
 const cm=integration();cm.applyChannelEvent(booking({externalBookingId:'draft-only',op:'created'}));
 cm.confirmCleaning('draft-only','cleaner-1');expect(cm.attemptCheckin('draft-only').allowed).toBe(true);
 expect(cm.getLifecycleGates('draft-only').find(x=>x.gateKey==='checkin_instructions_sent')?.status).not.toBe('completed');
});

it('recomputes registration readiness after the stay profile changes',()=>{
 const cm=integration();cm.applyChannelEvent(booking({externalBookingId:'profile-change',op:'created'}));
 expect(cm.getMvdPacket('profile-change')?.applicable).toBe(false);
 cm.setStayProfile(PROPERTY,{lodgingKind:'short_term_dwelling',receivingParty:'individual_host',jurisdiction:'RU',guestStatus:'foreign_citizen',guestCount:2,language:'en'});
 expect(cm.getMvdPacket('profile-change')).toMatchObject({applicable:true,submitted:false});
});


it('does not replay lifecycle or housekeeping on stale booking with fresh contact revision',()=>{
 const cm=integration();const first=booking({externalBookingId:'contact-no-lifecycle-replay',op:'created',externalRevision:10,contactRevision:5});
 expect(cm.applyChannelEvent(first).accepted).toBe(true);
 const before=structuredClone({housekeeping:cm.getHousekeeping(first.externalBookingId),gates:cm.getLifecycleGates(first.externalBookingId),drafts:cm.getCommunicationDrafts(first.externalBookingId)});
 expect(cm.applyChannelEvent({...first,op:'cancelled',status:'cancelled',externalRevision:9,contactRevision:6,guestContactRef:'fresh-contact'})).toMatchObject({accepted:true,message:'contact_updated',booking:{status:'confirmed',contactRevision:6,guestContactRef:'fresh-contact'}});
 expect({housekeeping:cm.getHousekeeping(first.externalBookingId),gates:cm.getLifecycleGates(first.externalBookingId),drafts:cm.getCommunicationDrafts(first.externalBookingId)}).toEqual(before);
 expect(cm.applyChannelEvent({...first,op:'updated',externalRevision:10,contactRevision:7,guestContactRef:null})).toMatchObject({accepted:true,booking:{guestContactRef:'fresh-contact',contactRevision:7}});
 expect(cm.getSentCount()).toBe(0);
});
