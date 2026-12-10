/**
 * Channel Manager → existing booking lifecycle coordinator (offline).
 *
 * The Live Core circuit is the booking/sync event source. Housekeeping,
 * readiness, guest support, MVD, memory, alternative placement and cascade
 * stay in their existing modules. This file does not create a second CM,
 * chessboard UI, or live send path.
 */
import { createHash } from 'node:crypto';
import {
  guestLifecycleStage,
  planGuestLifecycleCommunication,
  type GuestLifecycleEvent,
  type GuestLifecycleEventType,
  type GuestLifecycleLanguage,
  type GuestLifecyclePlan,
  type GuestLifecycleReservationContext,
} from '@/lib/communication/guest-lifecycle';
import { evaluateOpsDecision, type OpsDecisionResult } from '@/lib/ops/decision-engine';
import type { IncidentRecord, PropertyCapabilities } from '@/lib/ops/types';
import { mapIncidentToUnitStatePatch } from '@/lib/ops/mappers';
import {
  AsiLiveCoreOfflineCircuit,
  decideOwnerAction,
  type ApplyResult,
  type CircuitBooking,
  type CircuitBookingEvent,
  type CircuitJournalEntry,
  type OwnerAuthorityMode,
  type OwnerDecision,
} from './channel-manager-offline-circuit';
import { evaluateBookingOpsAutomation } from './decision-engine';
import {
  BOOKING_LIFECYCLE_GATE_KEYS,
  type BookingLifecycleGate,
  type BookingLifecycleGateKey,
  type BookingLifecycleStatus,
} from './lifecycle-types';
import { canReleaseCheckInInstructions, computePhysicalReadiness, validateCleaningTransition } from './physical-readiness-execution';
import { computePropertyReadinessGate } from './readiness-gate';
import {
  createRuMvdPacket,
  evaluateRuMvdApplicability,
  prepareRuMvdPacket,
  submitRuMvdPacket,
  validateRuMvdPacket,
  type RuGuestLegalStatus,
  type RuLodgingKind,
  type RuMvdPacket,
  type RuReceivingPartyStatus,
} from './ru-mvd-registration-adapter';
import { selectEarliestEligibleUpcomingBooking } from './turnover-cleaning-activation';
import type { BookingOpsTask, BookingOpsTaskType } from './task-types';
import type { BookingOpsRecord } from './types';

export const LIFECYCLE_INTEGRATION_SCHEMA_VERSION = 1;
export const LOCK_CODE_NEVER_STORED = false;
export const REAL_SENDS_ENABLED = false;

export type HousekeepingTaskState = {
  id: string;
  bookingId: string;
  previousBookingId: string | null;
  taskType: BookingOpsTaskType;
  status: 'open' | 'assigned' | 'in_progress' | 'completed' | 'verified' | 'cancelled' | 'overdue';
  assignedCleanerId: string | null;
  dueAt: string;
  confirmedReady: boolean;
};

export type StaffCleaner = {
  id: string;
  name: string;
  available: boolean;
  propertyIds?: string[];
};

export type NetworkProperty = {
  propertyId: string;
  accountId: string;
  capacity: number;
  label: string;
};

export type PropertyStayProfile = {
  lodgingKind: RuLodgingKind;
  receivingParty: RuReceivingPartyStatus;
  jurisdiction: 'RU' | 'other';
  guestStatus: RuGuestLegalStatus;
  guestCount: number;
  language: GuestLifecycleLanguage | 'zh' | 'kk' | 'uk';
};

export type DeviceSignalKind = 'lock' | 'door' | 'occupancy' | 'noise' | 'smoke' | 'water';

export type DeviceSignal = {
  at: string;
  propertyId: string;
  bookingId?: string;
  kind: DeviceSignalKind;
  value: number;
  critical?: boolean;
};

export type CommunicationDraft = {
  bookingId: string;
  eventType: GuestLifecycleEventType;
  language: GuestLifecycleLanguage;
  requestedLanguage: string;
  stage: GuestLifecyclePlan['stage'];
  text: string | null;
  safeSummary: string;
  delivery: 'dry_run';
  sent: false;
  operatorRequired: boolean;
};

export type AlternativePlacementIntent = {
  bookingId: string;
  fromPropertyId: string;
  candidatePropertyId: string | null;
  reason: 'cleaning_unverified' | 'overbooking' | 'incident' | 'property_unready';
  guestConsentRequired: true;
  relocated: false;
  guaranteed: false;
};

export type LockAccessIntent = {
  bookingId: string;
  granted: boolean;
  codeStored: false;
  reason: string;
};

export type OwnerObservation = {
  operatingUser: 'asi_executive_loop';
  ownerRole: 'policy_observe_intervene';
  chessboardUi: false;
  ownerMode: OwnerAuthorityMode;
  bookings: number;
  exceptions: CircuitJournalEntry[];
  openTasks: number;
  unreadyProperties: string[];
  communicationsQueued: number;
  communicationsSent: 0;
  mvdSubmitted: 0;
  outboundWrites: number;
};

const CASCADE_WINDOW_MS = 10 * 60 * 1000;

function nights(checkIn: string, checkOut: string): number {
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.round((end - start) / (24 * 60 * 60 * 1000));
}

function taskKey(bookingId: string, taskType: BookingOpsTaskType): string {
  return `${bookingId}:${taskType}`;
}

function mapLanguage(requested: string): GuestLifecycleLanguage {
  return requested === 'en' ? 'en' : 'ru';
}

function lifecycleGate(bookingId: string, gateKey: BookingLifecycleGateKey, status: BookingLifecycleStatus, now: string): BookingLifecycleGate {
  return {
    id: `${bookingId}:${gateKey}`,
    bookingId,
    gateKey,
    status,
    source: 'integration',
    updatedAt: now,
    completedAt: status === 'completed' || status === 'skipped' ? now : null,
    reason: null,
    note: null,
    metadata: {},
  };
}

function opsRecordFromBooking(booking: CircuitBooking, extra: Partial<BookingOpsRecord> = {}): BookingOpsRecord {
  return {
    id: booking.externalBookingId,
    bookingId: booking.externalBookingId,
    guestName: booking.guestSafeName ?? 'Гость',
    guestPhone: '+79990000000',
    guestEmail: null,
    guestTelegram: null,
    propertyId: booking.propertyId,
    propertyLabel: booking.propertyId,
    otaSource: booking.channel,
    checkInAt: `${booking.checkInDate}T14:00:00.000Z`,
    checkOutAt: `${booking.checkOutDate}T12:00:00.000Z`,
    opsStatus: 'created',
    manualNextAction: null,
    isBlocked: false,
    blockerReason: null,
    documentsStatus: 'verified',
    contractStatus: 'signed',
    depositStatus: 'confirmed',
    mvdStatus: 'not_required',
    checkinReadinessStatus: 'in_progress',
    unitReadinessStatus: 'not_ready',
    notes: null,
    createdAt: booking.checkInDate,
    updatedAt: booking.checkOutDate,
    ...extra,
  };
}

function opsTask(bookingId: string, taskType: BookingOpsTaskType, status: BookingOpsTask['status']): BookingOpsTask {
  return {
    id: taskKey(bookingId, taskType),
    bookingOpsRecordId: bookingId,
    bookingId,
    taskType,
    title: taskType,
    description: null,
    status,
    priority: 'normal',
    source: 'system',
    dueAt: null,
    completedAt: status === 'completed' ? new Date().toISOString() : null,
    metadata: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export class AsiChannelLifecycleIntegration {
  readonly circuit: AsiLiveCoreOfflineCircuit;
  private ownerMode: OwnerAuthorityMode;
  private staff: StaffCleaner[];
  private network: NetworkProperty[];
  private profiles = new Map<string, PropertyStayProfile>();
  private capabilities: PropertyCapabilities;
  private housekeeping = new Map<string, HousekeepingTaskState>();
  private gates = new Map<string, BookingLifecycleGate[]>();
  private mvd = new Map<string, RuMvdPacket>();
  private drafts: CommunicationDraft[] = [];
  private placements: AlternativePlacementIntent[] = [];
  private locks: LockAccessIntent[] = [];
  private deviceLog: DeviceSignal[] = [];
  private incidents: IncidentRecord[] = [];
  private blockedIncidentProperties = new Set<string>();
  private clock: () => string;
  private sentCount = 0;
  private mvdSubmitCount = 0;
  private networkCalls = 0;

  constructor(input: {
    circuit: AsiLiveCoreOfflineCircuit;
    ownerMode?: OwnerAuthorityMode;
    staff?: StaffCleaner[];
    network?: NetworkProperty[];
    capabilities?: PropertyCapabilities;
    now?: () => string;
  }) {
    this.circuit = input.circuit;
    this.ownerMode = input.ownerMode ?? 'green';
    this.staff = input.staff ?? [];
    this.network = input.network ?? [];
    this.capabilities = input.capabilities ?? {
      smartLock: true,
      noiseSensor: true,
      smokeSensor: true,
      doorSensor: true,
      brandedKitLevel: 'standard',
    };
    this.clock = input.now ?? (() => new Date().toISOString());
  }

  setStayProfile(propertyId: string, profile: PropertyStayProfile): void {
    this.profiles.set(propertyId, {...profile});
    for(const booking of this.circuit.getBookings()){
      if(booking.propertyId!==propertyId||booking.status==='cancelled'||this.getLifecycleGates(booking.externalBookingId).some(g=>g.gateKey==='guest_checked_in'&&g.status==='completed'))continue;
      this.mvd.delete(booking.externalBookingId);
      this.prepareMvd(booking);
      this.placements=this.placements.filter(x=>x.bookingId!==booking.externalBookingId);
    }
  }

  applyChannelEvent(event: CircuitBookingEvent): ApplyResult {
    const previous = this.circuit.getBookings().find(item => item.externalBookingId === event.externalBookingId);
    const result = this.circuit.applyEvent(event);
    if (result.accepted && !result.replayed && result.booking) {
      const current = result.booking;
      // A stale booking half must not trigger cancellation, reopen a stay,
      // recreate housekeeping or dispatch another lifecycle transition.
      if(result.message==='contact_updated')return result;
      const changedStay = previous && (previous.checkInDate !== current.checkInDate
        || previous.checkOutDate !== current.checkOutDate || previous.propertyId !== current.propertyId
        || previous.status === 'cancelled');
      const alreadyCheckedIn = this.getLifecycleGates(current.externalBookingId)
        .some(gate => gate.gateKey === 'guest_checked_in' && gate.status === 'completed');
      if (current.status === 'cancelled' || (changedStay && !alreadyCheckedIn)) {
        this.invalidatePreArrivalReadiness(current.externalBookingId);
        this.mvd.delete(current.externalBookingId);
      }
      if (previous?.status === 'cancelled' && current.status !== 'cancelled' && !alreadyCheckedIn) {
        this.noteGate(current.externalBookingId, 'booking_closed', 'pending');
      }
      this.syncFromBooking(current, event.op);
    }
    return result;
  }

  applySnapshotAtomically(events:CircuitBookingEvent[]):ApplyResult[]{
    const prior=structuredClone({housekeeping:this.housekeeping,gates:this.gates,mvd:this.mvd,drafts:this.drafts,placements:this.placements,locks:this.locks});
    const rollback=()=>{this.housekeeping=prior.housekeeping;this.gates=prior.gates;this.mvd=prior.mvd;this.drafts=prior.drafts;this.placements=prior.placements;this.locks=prior.locks;};
    try{const results=this.circuit.applySnapshotAtomically(events,e=>this.applyChannelEvent(e));if(results.some(r=>!r.accepted||r.conflict))rollback();return results;}catch(error){rollback();throw error;}
  }

  getHousekeeping(bookingId: string): HousekeepingTaskState | null {
    return this.housekeeping.get(taskKey(bookingId, 'cleaning_needed'))
      ?? [...this.housekeeping.values()].find((item) => item.bookingId === bookingId) ?? null;
  }

  getLifecycleGates(bookingId: string): BookingLifecycleGate[] {
    return this.gates.get(bookingId) ?? [];
  }

  getMvdPacket(bookingId: string): RuMvdPacket | null {
    return this.mvd.get(bookingId) ?? null;
  }

  getCommunicationDrafts(bookingId?: string): CommunicationDraft[] {
    return bookingId ? this.drafts.filter((item) => item.bookingId === bookingId) : [...this.drafts];
  }

  getPlacements(): AlternativePlacementIntent[] {
    return [...this.placements];
  }

  getLockIntents(): LockAccessIntent[] {
    return [...this.locks];
  }

  getIncidents(): IncidentRecord[] {
    return [...this.incidents];
  }

  getSentCount(): number {
    return this.sentCount;
  }

  getMvdSubmitCount(): number {
    return this.mvdSubmitCount;
  }

  getNetworkCallCount(): number {
    return this.networkCalls + this.circuit.getNetworkCallCount();
  }

  ownerObserve(): OwnerObservation {
    const unready = this.circuit.getBookings()
      .filter((booking) => booking.status !== 'cancelled' && !this.isPropertyReady(booking.externalBookingId))
      .map((booking) => booking.propertyId);
    return {
      operatingUser: 'asi_executive_loop',
      ownerRole: 'policy_observe_intervene',
      chessboardUi: false,
      ownerMode: this.ownerMode,
      bookings: this.circuit.getBookings().length,
      exceptions: this.circuit.getJournal().filter((item) => Boolean(item.code)),
      openTasks: [...this.housekeeping.values()].filter((item) => item.status !== 'verified' && item.status !== 'cancelled').length,
      unreadyProperties: [...new Set(unready)],
      communicationsQueued: this.drafts.length,
      communicationsSent: 0,
      mvdSubmitted: 0,
      outboundWrites: this.circuit.getOutboundWriteCount(),
    };
  }

  confirmCleaning(bookingId: string, cleanerId: string): HousekeepingTaskState {
    if (this.requireBooking(bookingId).status === 'cancelled') throw new Error('booking_cancelled');
    const task = this.requireHousekeeping(bookingId);
    const executorId = cleanerId || task.assignedCleanerId;
    if (!executorId) throw new Error('cleaning_executor_required');
    const path = ['assigned', 'in_progress', 'completed', 'verified'] as const;
    let current = this.toCleaningStatus(task.status);
    for (const next of path) {
      if (current === 'verified') break;
      if (current === next) continue;
      validateCleaningTransition({
        currentStatus: current,
        nextStatus: next,
        hasExecutor: true,
      });
      current = next;
    }
    task.status = 'verified';
    task.confirmedReady = true;
    task.assignedCleanerId = executorId;
    this.completeGate(bookingId, 'cleaning_scheduled');
    this.completeGate(bookingId, 'linen_scheduled');
    this.completeGate(bookingId, 'inspection_scheduled');
    if(!this.blockedIncidentProperties.has(this.requireBooking(bookingId).propertyId))this.completeGate(bookingId, 'property_ready');
    return task;
  }

  markCleaningOverdue(bookingId: string): { replacement: StaffCleaner | null; placement: AlternativePlacementIntent | null } {
    const task = this.requireHousekeeping(bookingId);
    task.status = 'overdue';
    const replacement = this.findReplacementCleaner(bookingId, task.assignedCleanerId);
    if (replacement) {
      task.assignedCleanerId = replacement.id;
      task.status = 'assigned';
      this.noteGate(bookingId, 'cleaning_scheduled', 'in_progress', `Замена исполнителя: ${replacement.name}`);
      return { replacement, placement: null };
    }
    const booking = this.requireBooking(bookingId);
    const placement = this.proposeAlternativePlacement(booking, 'cleaning_unverified');
    return { replacement: null, placement };
  }

  attemptCheckin(bookingId: string): {
    allowed: boolean;
    ready: boolean;
    lock: LockAccessIntent;
    communication: CommunicationDraft | null;
    placement: AlternativePlacementIntent | null;
  } {
    const booking = this.requireBooking(bookingId);
    if (booking.status === 'cancelled') {
      const lock: LockAccessIntent = { bookingId, granted: false, codeStored: false, reason: 'booking_cancelled' };
      this.locks.push(lock);
      return { allowed: false, ready: false, lock, communication: null, placement: null };
    }
    const ready = this.isPropertyReady(bookingId);
    this.prepareMvd(booking);
    const legal = this.mvd.get(bookingId);
    const physical = computePhysicalReadiness({
      cleaningStatus: ready ? 'verified' : 'pending',
      linenStatus: ready ? 'verified' : 'pending',
      suppliesStatus: ready ? 'verified' : 'pending',
      finalApproved: ready,
    });
    const release = canReleaseCheckInInstructions({
      legalReady: Boolean(legal && (!legal.applicable || legal.status === 'export_ready' || legal.status === 'not_required')),
      physical,
    });
    const lock: LockAccessIntent = {
      bookingId,
      granted: release.allowed && this.capabilities.smartLock,
      codeStored: LOCK_CODE_NEVER_STORED,
      reason: release.allowed ? 'Готовность подтверждена, код не сохраняется в памяти гостя.' : release.blockerKeys.join(','),
    };
    this.locks.push(lock);
    if (!release.allowed) {
      this.noteGate(bookingId, 'property_ready', 'blocked', 'Объект не готов к заселению без подтверждения.');
      const placement = this.proposeAlternativePlacement(booking, 'property_unready');
      return { allowed: false, ready: false, lock, communication: null, placement };
    }
    this.completeGate(bookingId, 'guest_checked_in');
    const communication = this.queueGuestSupport(booking, 'checkin.ready', true);
    this.queueGuestSupport(booking, 'stay.checkin_followup', true);
    return { allowed: true, ready: true, lock, communication, placement: null };
  }

  checkout(bookingId: string): HousekeepingTaskState {
    const booking = this.requireBooking(bookingId);
    if (booking.status === 'cancelled') throw new Error('booking_cancelled');
    this.completeGate(bookingId, 'guest_checked_out');
    this.queueGuestSupport(booking, 'guest.checked_out', true);
    return this.planHousekeepingAfterCheckout(booking);
  }

  ingestDeviceSignal(signal: DeviceSignal): OpsDecisionResult[] {
    this.deviceLog.push(signal);
    const incidents = this.correlateCascade(signal);
    const results: OpsDecisionResult[] = [];
    for (const incident of incidents) {
      if(this.incidents.some(x=>x.incidentId===incident.incidentId))continue;
      this.incidents.push(incident);
      const decision = evaluateOpsDecision({
        incident,
        evidenceConfidence: signal.critical || incident.severity === 'high' ? 'high' : 'medium',
        costTier: incident.severity === 'high' ? 'major' : 'minor',
        guestTier: 'strict',
        toleranceScore: 50,
        incidentHistoryCount: this.incidents.filter((item) => item.propertyId === incident.propertyId).length - 1,
        delegationLevel: this.ownerMode === 'green' ? 'hard' : this.ownerMode === 'yellow' ? 'medium' : 'soft',
        bookingChannel: 'ota',
      });
      results.push(decision);
      if (decision.blockCheckin) {
        this.blockedIncidentProperties.add(incident.propertyId);
        const booking = this.circuit.getBookings().find(item=>item.externalBookingId===incident.reservationRef&&item.propertyId===incident.propertyId);
        if (booking) {
          this.noteGate(booking.externalBookingId, 'property_ready', 'blocked', decision.reasons.join('; '));
          this.proposeAlternativePlacement(booking, 'incident');
        }
      }
      mapIncidentToUnitStatePatch(incident);
    }
    return results;
  }

  trySubmitMvd(bookingId: string): never {
    void bookingId;
    this.mvdSubmitCount += 1;
    return submitRuMvdPacket();
  }

  ownerIntervene(bookingId: string, action: 'confirm_ready' | 'skip_mvd'): OwnerDecision {
    const decision = decideOwnerAction(this.ownerMode, 'update');
    if (decision === 'blocked' || decision === 'confirm_required') return decision;
    if (action === 'confirm_ready') this.confirmCleaning(bookingId, 'owner');
    if (action === 'skip_mvd') {
      const packet = this.mvd.get(bookingId);
      if (packet) this.mvd.set(bookingId, { ...packet, applicable: false, status: 'not_required', submitted: false, accepted: false });
    }
    return decision;
  }

  private syncFromBooking(booking: CircuitBooking, op: CircuitBookingEvent['op']): void {
    this.ensureGates(booking);
    if (op === 'cancelled' || booking.status === 'cancelled') {
      this.cancelOpenHousekeeping(booking.externalBookingId);
      this.completeGate(booking.externalBookingId, 'booking_closed');
      this.queueGuestSupport(booking, 'reservation.cancelled', true);
      return;
    }
    this.completeGate(booking.externalBookingId, 'booking_received');
    this.queueGuestSupport(booking, op === 'created' ? 'reservation.created' : 'reservation.confirmed', true);
    this.prepareMvd(booking);
    if (op === 'created' || op === 'updated' || op === 'restored') {
      this.ensurePreArrivalHousekeeping(booking);
    }
    evaluateBookingOpsAutomation(opsRecordFromBooking(booking, {
      mvdStatus: this.mvd.get(booking.externalBookingId)?.applicable ? 'required' : 'not_required',
    }));
  }

  private ensureGates(booking: CircuitBooking): void {
    if (this.gates.has(booking.externalBookingId)) return;
    const now = this.clock();
    this.gates.set(
      booking.externalBookingId,
      BOOKING_LIFECYCLE_GATE_KEYS.map((key) => lifecycleGate(booking.externalBookingId, key, 'pending', now)),
    );
  }

  private completeGate(bookingId: string, gateKey: BookingLifecycleGateKey): void {
    this.noteGate(bookingId, gateKey, 'completed');
  }

  private noteGate(bookingId: string, gateKey: BookingLifecycleGateKey, status: BookingLifecycleStatus, reason?: string): void {
    const now = this.clock();
    const gates = this.gates.get(bookingId) ?? [];
    this.gates.set(bookingId, gates.map((gate) => (
      gate.gateKey === gateKey
        ? { ...gate, status, reason: reason ?? gate.reason, updatedAt: now, completedAt: status === 'completed' || status === 'skipped' ? now : null }
        : gate
    )));
  }

  private prepareMvd(booking: CircuitBooking): void {
    if (this.mvd.has(booking.externalBookingId)) return;
    const profile = this.profiles.get(booking.propertyId) ?? {
      lodgingKind: 'short_term_dwelling' as const,
      receivingParty: 'individual_host' as const,
      jurisdiction: 'RU' as const,
      guestStatus: 'ru_citizen' as const,
      guestCount: 2,
      language: 'ru' as const,
    };
    const applicability = evaluateRuMvdApplicability({
      jurisdiction: profile.jurisdiction,
      lodgingKind: profile.lodgingKind,
      receivingParty: profile.receivingParty,
      guestStatus: profile.guestStatus,
      stayNights: nights(booking.checkInDate, booking.checkOutDate),
    });
    let packet = createRuMvdPacket({
      bookingId: booking.externalBookingId,
      applicability,
      now: this.clock(),
      checkInDate: booking.checkInDate,
    });
    if (packet.applicable) {
      packet = prepareRuMvdPacket(packet, this.clock(), `mvd-ref-${booking.externalBookingId}`);
      packet = validateRuMvdPacket(packet, this.clock());
      this.noteGate(booking.externalBookingId, 'mvd_report_prepared', 'completed');
      this.noteGate(booking.externalBookingId, 'mvd_report_submitted', 'blocked', 'Внешняя подача отключена.');
    } else {
      this.noteGate(booking.externalBookingId, 'mvd_report_prepared', 'skipped', applicability.reason);
      this.noteGate(booking.externalBookingId, 'mvd_report_submitted', 'skipped', applicability.reason);
    }
    this.mvd.set(booking.externalBookingId, packet);
  }

  private toCleaningStatus(status: HousekeepingTaskState['status']): 'pending' | 'assigned' | 'in_progress' | 'completed' | 'verified' | 'cancelled' | 'blocked' {
    if (status === 'open' || status === 'overdue') return 'pending';
    return status;
  }

  private ensurePreArrivalHousekeeping(booking: CircuitBooking): HousekeepingTaskState {
    const existing = this.housekeeping.get(taskKey(booking.externalBookingId, 'cleaning_needed'));
    if (existing && existing.status !== 'cancelled') {
      existing.dueAt = `${booking.checkInDate}T12:00:00.000Z`;
      return existing;
    }
    const cleaner = this.assignCleaner(booking.propertyId, null);
    const task: HousekeepingTaskState = {
      id: taskKey(booking.externalBookingId, 'cleaning_needed'),
      bookingId: booking.externalBookingId,
      previousBookingId: null,
      taskType: 'cleaning_needed',
      status: cleaner ? 'assigned' : 'open',
      assignedCleanerId: cleaner?.id ?? null,
      dueAt: `${booking.checkInDate}T12:00:00.000Z`,
      confirmedReady: false,
    };
    this.housekeeping.set(task.id, task);
    this.noteGate(booking.externalBookingId, 'cleaning_scheduled', cleaner ? 'in_progress' : 'pending');
    return task;
  }

  private planHousekeepingAfterCheckout(previous: CircuitBooking): HousekeepingTaskState {
    const candidates = this.circuit.getBookings()
      .filter((item) => item.propertyId === previous.propertyId)
      .map((item) => ({
        id: item.externalBookingId,
        account_id: this.circuit.accountId,
        property_id: item.propertyId,
        check_in_at: `${item.checkInDate}T14:00:00.000Z`,
        normalized_status: item.status,
      }));
    const next = selectEarliestEligibleUpcomingBooking({
      previousBookingId: previous.externalBookingId,
      accountId: this.circuit.accountId,
      propertyId: previous.propertyId,
      boundary: `${previous.checkOutDate}T12:00:00.000Z`,
      candidates,
    });
    const targetId = next?.id ?? previous.externalBookingId;
    const existing = this.housekeeping.get(taskKey(targetId, 'cleaning_needed'));
    if (existing && existing.status !== 'cancelled'&&existing.previousBookingId===previous.externalBookingId) {
      return existing;
    }
    // A prior arrival cleaning approval cannot certify the next turnover.
    if(existing){existing.status='cancelled';existing.confirmedReady=false;}
    this.noteGate(targetId,'property_ready','pending','Fresh turnover cleaning required.');

    const cleaner = this.assignCleaner(previous.propertyId, null);
    const task: HousekeepingTaskState = {
      id: taskKey(targetId, 'cleaning_needed'),
      bookingId: targetId,
      previousBookingId: previous.externalBookingId,
      taskType: next ? 'cleaning_needed' : 'cleaning_needed',
      status: cleaner ? 'assigned' : 'open',
      assignedCleanerId: cleaner?.id ?? null,
      dueAt: next ? String(next.check_in_at) : `${previous.checkOutDate}T18:00:00.000Z`,
      confirmedReady: false,
    };
    this.housekeeping.set(task.id, task);
    this.noteGate(targetId, 'cleaning_scheduled', cleaner ? 'in_progress' : 'pending');
    return task;
  }

  /** An old pre-arrival approval cannot authorize a different or cancelled stay.
   * Keep the same task key; a replacement task will be planned from current dates.
   * Only offline drafts are invalidated here, never a real sent-message record.
   */
  private invalidatePreArrivalReadiness(bookingId: string): void {
    this.placements=this.placements.filter(x=>x.bookingId!==bookingId);
    const task = this.housekeeping.get(taskKey(bookingId, 'cleaning_needed'));
    if (task) { task.status = 'cancelled'; task.confirmedReady = false; }
    for (const key of ['cleaning_scheduled', 'linen_scheduled', 'inspection_scheduled',
      'property_ready', 'checkin_instructions_sent'] as const) {
      this.noteGate(bookingId, key, 'pending', 'Stay changed; fresh readiness required.');
    }
    this.drafts = this.drafts.filter(draft => draft.bookingId !== bookingId
      || !['checkin.ready', 'stay.checkin_followup'].includes(draft.eventType));
  }

  private cancelOpenHousekeeping(bookingId: string): void {
    for (const task of this.housekeeping.values()) {
      if (task.bookingId === bookingId && task.status !== 'verified') {
        task.status = 'cancelled';
      }
    }
  }

  private assignCleaner(propertyId: string, excludeId: string | null): StaffCleaner | null {
    return this.staff.find((person) => (
      person.available
      && person.id !== excludeId
      && (!person.propertyIds || person.propertyIds.includes(propertyId))
      && ![...this.housekeeping.values()].some((task) => task.assignedCleanerId === person.id && task.status !== 'verified' && task.status !== 'cancelled')
    )) ?? null;
  }

  private findReplacementCleaner(bookingId: string, failedId: string | null): StaffCleaner | null {
    const booking = this.requireBooking(bookingId);
    return this.assignCleaner(booking.propertyId, failedId);
  }

  private isPropertyReady(bookingId: string): boolean {
    const booking = this.circuit.getBookings().find((item) => item.externalBookingId === bookingId);
    if (!booking || booking.status === 'cancelled'||this.blockedIncidentProperties.has(booking.propertyId)) return false;
    const cleaning = this.getHousekeeping(bookingId);
    const tasks: BookingOpsTask[] = [
      opsTask(bookingId, 'checkout_confirmed', 'completed'),
    ];
    if (cleaning?.status === 'verified') {
      tasks.push(
        opsTask(bookingId, 'cleaning_done', 'completed'),
        opsTask(bookingId, 'linen_replaced', 'completed'),
        opsTask(bookingId, 'unit_ready_for_next_guest', 'completed'),
      );
    }
    const gate = computePropertyReadinessGate(opsRecordFromBooking(booking, {
      unitReadinessStatus: cleaning?.status === 'verified' ? 'ready' : 'not_ready',
    }), tasks);
    return gate.ready;
  }

  private queueGuestSupport(booking: CircuitBooking, eventType: GuestLifecycleEventType, accessAllowed: boolean): CommunicationDraft {
    const profile = this.profiles.get(booking.propertyId);
    const requested = profile?.language ?? 'ru';
    const language = mapLanguage(requested);
    const memory = booking.guestId ? this.circuit.getGuestMemory(this.circuit.accountId, booking.guestId) : null;
    const event: GuestLifecycleEvent = {
      eventType,
      reservationId: booking.externalBookingId,
      propertyId: booking.propertyId,
      guestId: booking.guestId ?? `anon:${booking.externalBookingId}`,
      occurredAt: this.clock(),
      source: 'channel_manager',
      sourceEventId: `${booking.externalBookingId}:${eventType}`,
      language,
    };
    const context: GuestLifecycleReservationContext = {
      bookingOpsRecordId: booking.externalBookingId,
      reservationId: booking.externalBookingId,
      propertyId: booking.propertyId,
      guestId: event.guestId,
      guestName: booking.guestSafeName ?? null,
      channel: 'telegram',
      targetId: booking.guestContactRef ?? booking.externalBookingId,
      checkInAt: `${booking.checkInDate}T14:00:00.000Z`,
      checkOutAt: `${booking.checkOutDate}T12:00:00.000Z`,
      propertyLabel: booking.propertyId,
      propertyKnowledge: null,
      guestMemory: memory ? {
        preferredLanguage: language,
        preferredCommunicationMode: 'text',
        returningGuest: memory.stayCount > 1,
        stayCount: memory.stayCount,
        lastStayAt: memory.lastStayAt,
        preferences: [],
        events: [],
      } : null,
      identityVerified: true,
      accessAllowed,
      reservationCancelled: booking.status === 'cancelled',
      operatorHandoffActive: this.ownerMode === 'red',
    };
    const plan = planGuestLifecycleCommunication({ event, context });
    const duplicate = this.drafts.find((item) => item.bookingId === booking.externalBookingId && item.eventType === eventType);
    if (duplicate) return duplicate;
    const draft: CommunicationDraft = {
      bookingId: booking.externalBookingId,
      eventType,
      language,
      requestedLanguage: requested,
      stage: guestLifecycleStage(eventType),
      text: plan.text,
      safeSummary: plan.safeSummary,
      delivery: 'dry_run',
      sent: false,
      operatorRequired: plan.action === 'operator' || this.ownerMode === 'red',
    };
    this.drafts.push(draft);
    // Dry-run draft is not proof of delivery. Keep checkin_instructions_sent pending.
    return draft;
  }

  private proposeAlternativePlacement(booking: CircuitBooking, reason: AlternativePlacementIntent['reason']): AlternativePlacementIntent {
    this.placements=this.placements.filter(x=>x.bookingId!==booking.externalBookingId||x.reason!==reason);
    const needed = nights(booking.checkInDate, booking.checkOutDate);
    const profile = this.profiles.get(booking.propertyId);
    const candidate = this.network.find((property) => {
      if (property.propertyId === booking.propertyId) return false;
      if (property.accountId !== this.circuit.accountId) return false;
      if (property.capacity < (profile?.guestCount ?? 1)) return false;
      const days = Array.from({ length: needed }, (_, index) => {
        const ts = Date.parse(`${booking.checkInDate}T00:00:00Z`) + index * 24 * 60 * 60 * 1000;
        return new Date(ts).toISOString().slice(0, 10);
      });
      return days.every((date) => this.circuit.getAvailability(property.propertyId, date) === 'open');
    });
    const intent: AlternativePlacementIntent = {
      bookingId: booking.externalBookingId,
      fromPropertyId: booking.propertyId,
      candidatePropertyId: candidate?.propertyId ?? null,
      reason,
      guestConsentRequired: true,
      relocated: false,
      guaranteed: false,
    };
    this.placements.push(intent);
    return intent;
  }

  private correlateCascade(latest: DeviceSignal): IncidentRecord[] {
    const from = Date.parse(latest.at) - CASCADE_WINDOW_MS;
    const window = this.deviceLog.filter((item) => item.propertyId === latest.propertyId && Date.parse(item.at) >= from && Date.parse(item.at)<=Date.parse(latest.at));
    const incidents: IncidentRecord[] = [];
    const critical = window.filter((item) => item.kind === 'smoke' || item.kind === 'water' || item.critical);
    for (const signal of critical) {
      incidents.push(this.incidentFromSignal(signal, signal.kind === 'water' ? 'damage' : signal.kind === 'smoke' ? 'smoking_suspected' : 'damage', 'high'));
    }
    if (incidents.length) return incidents;
    const noise = window.some((item) => item.kind === 'noise' && item.value >= 70);
    const door = window.some((item) => item.kind === 'door');
    const occupancy = window.filter((item) => item.kind === 'occupancy').reduce((max, item) => Math.max(max, item.value), 0);
    const expected = this.profiles.get(latest.propertyId)?.guestCount ?? 2;
    if (noise && door && occupancy > expected) {
      incidents.push(this.incidentFromSignal(latest, 'party_suspected', 'medium'));
    }
    if (latest.kind === 'lock' && latest.value < 0) {
      incidents.push(this.incidentFromSignal(latest, 'unauthorized_access', 'high'));
    }
    return incidents;
  }

  private incidentFromSignal(
    signal: DeviceSignal,
    type: IncidentRecord['type'],
    severity: IncidentRecord['severity'],
  ): IncidentRecord {
    return {
      incidentId: createHash('sha256').update(`${signal.propertyId}:${signal.at}:${type}`).digest('hex').slice(0, 16),
      propertyId: signal.propertyId,
      reservationRef: signal.bookingId,
      source: signal.kind === 'noise' ? 'noise_sensor' : signal.kind === 'smoke' ? 'smoke_sensor' : signal.kind === 'door' || signal.kind === 'lock' ? 'door_sensor' : 'owner',
      type,
      severity,
      evidenceStatus: 'collected',
      contactStrategy: 'operator_review',
      otaCaseRequired: false,
      directGuestSensitive: false,
      createdAt: signal.at,
    };
  }

  private requireBooking(bookingId: string): CircuitBooking {
    const booking = this.circuit.getBookings().find((item) => item.externalBookingId === bookingId);
    if (!booking) throw new Error('booking_not_found');
    return booking;
  }

  private requireHousekeeping(bookingId: string): HousekeepingTaskState {
    const task = this.getHousekeeping(bookingId);
    if (!task) throw new Error('housekeeping_not_planned');
    return task;
  }
}

export function fingerprintLifecycleState(integration: AsiChannelLifecycleIntegration): string {
  return createHash('sha256').update(JSON.stringify({
    bookings: integration.circuit.getBookings(),
    drafts: integration.getCommunicationDrafts(),
    mvd: integration.circuit.getBookings().map((item) => integration.getMvdPacket(item.externalBookingId)),
    sent: integration.getSentCount(),
    network: integration.getNetworkCallCount(),
  })).digest('hex');
}

export { REAL_OTA_PUBLISHING_ENABLED } from './channel-publishing-preparation';
