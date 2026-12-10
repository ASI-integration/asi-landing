/**
 * ASI Channel Manager Live Core — offline completeness circuit (Phase 1).
 *
 * Completes the existing Live Core: booking create/modify/cancel/restore,
 * internal availability and rates, idempotency, conflict detection, dual-run,
 * recovery, guest-memory seam, channel economics, owner authority, and
 * paid-CM cutover. This is not a second channel manager and not a chessboard UI.
 *
 * Real OTA, payments, outbound messages, and external price/availability
 * writes remain disabled.
 */
import { createHash } from 'node:crypto';
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  classifyBookingChange,
  computeIncrementalBatchHash,
  rejectLiveCoreOutboundWrite,
  type ChannelLiveBookingChangeKind,
  type ChannelLiveCalendarDay,
  type ChannelLiveCommittedCursor,
  type ChannelLiveExternalBooking,
  type ChannelLiveIncrementalBatch,
  type NormalizedExternalBookingStatus,
} from './channel-manager-live-core';
import { containsForbiddenGuestMemoryContent } from '@/lib/communication/guest-long-term-memory';
import {
  bindVerifiedChannelIdentity,
  createChannelIdentityStore,
  type ChannelIdentityStore,
  type IdentityConflictRecord,
  type VerifiedIdentityEvidence,
} from '@/lib/communication/identity';
import { CHANNEL_PROVIDER_ADAPTERS } from './channel-manager-access-import';
import {
  ASI_OTA_QUOTA_CANDIDATES,
  createOtaQuotaAdapter,
  createTransitionalChannelManagerAdapter,
  TRANSITIONAL_CHANNEL_MANAGER_SOURCES,
} from './channel-manager-ota-adapters';
import { REAL_OTA_PUBLISHING_ENABLED } from './channel-publishing-preparation';

export const OFFLINE_CIRCUIT_SCHEMA_VERSION = 1;

export type OwnerAuthorityMode = 'green' | 'yellow' | 'red';
export type CircuitExceptionKind =
  | 'overbooking'
  | 'identity_conflict'
  | 'payout_mismatch'
  | 'disconnect'
  | 'write_attempt'
  | 'stale_sync'
  | 'forbidden_memory';

export type OwnerDecision =
  | 'auto'
  | 'review'
  | 'confirm_required'
  | 'blocked'
  | 'escalate';

export type CutoverPhase =
  | 'idle'
  | 'imported'
  | 'reconciled'
  | 'dual_run'
  | 'accepted'
  | 'external_disabled'
  | 'rolled_back';

export type AvailabilityStatus = 'open' | 'blocked' | 'booked';

export type CircuitJournalEntry = {
  at: string;
  kind: string;
  code?: string;
  message: string;
  bookingId?: string;
  wroteOutbound: false;
};

export type CircuitBooking = {
  externalBookingId: string;
  propertyId: string;
  checkInDate: string;
  checkOutDate: string;
  status: NormalizedExternalBookingStatus;
  changeKind: ChannelLiveBookingChangeKind;
  guestSafeName?: string | null;
  guestContactRef?: string | null;
  channel: string;
  corporate?: boolean;
  grossMinor?: number;
  commissionMinor?: number;
  payoutMinor?: number;
  guestId?: string | null;
  externalRevision?: number;
  contactRevision?: number;
  contactPayloadHash?: string;
};

export type GuestMemoryRecord = {
  guestId: string;
  accountId: string;
  stayCount: number;
  lastStayAt: string | null;
  events: Array<{ type: string; bookingReference: string | null }>;
};

export type DualRunDiff = {
  externalBookingId: string;
  field: string;
  externalValue: string | null;
  asiValue: string | null;
};

export type CircuitSnapshot = {
  schemaVersion: number;
  accountId: string;
  propertyId: string;
  bookings: CircuitBooking[];
  availability: Array<{ propertyId: string; date: string; status: AvailabilityStatus; bookingId: string | null }>;
  rates: ChannelLiveCalendarDay[];
  journal: CircuitJournalEntry[];
  cursor: ChannelLiveCommittedCursor | null;
  lastBatchHash: string | null;
  runningSync: boolean;
  runningSyncStartedAt: string | null;
  disconnected: boolean;
  queuedEvents: CircuitBookingEvent[];
  cutover: CutoverPhase;
  ownerMode: OwnerAuthorityMode;
  outboundWrites: number;
  networkCalls: number;
  guestMemory: GuestMemoryRecord[];
  identity: ReturnType<typeof serializeIdentityStore>;
  payouts: ChannelPayoutRecord[];
  appliedEventKeys?: Array<[string,string]>;
};

export type CircuitBookingEvent = CircuitBooking & {
  op: 'created' | 'updated' | 'cancelled' | 'restored';
  idempotencyKey?: string;
};

export type ChannelPayoutRecord = {
  channel: string;
  bookingId: string;
  grossMinor: number;
  commissionMinor: number;
  payoutMinor: number;
  expectedPayoutMinor: number;
};

export type ApplyResult = {
  accepted: boolean;
  replayed: boolean;
  conflict: boolean;
  skipped: boolean;
  decision: OwnerDecision;
  booking?: CircuitBooking;
  message: string;
};

const STALE_SYNC_MS = 30 * 60 * 1000;

function datesExclusive(checkIn: string, checkOut: string): string[] {
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start ||
      new Date(start).toISOString().slice(0,10)!==checkIn || new Date(end).toISOString().slice(0,10)!==checkOut) return [];
  const days: string[] = [];
  for (let ts = start; ts < end; ts += 24 * 60 * 60 * 1000) {
    days.push(new Date(ts).toISOString().slice(0, 10));
  }
  return days;
}

function occupancyKey(propertyId: string, date: string): string {
  return `${propertyId}\0${date}`;
}

function serializeIdentityStore(store: ChannelIdentityStore) {
  return {
    guests: [...store.guests.values()],
    bindings: [...store.bindings.values()],
    conflicts: [...store.conflicts],
  };
}

function restoreIdentityStore(raw: CircuitSnapshot['identity']): ChannelIdentityStore {
  const store = createChannelIdentityStore();
  for (const guest of raw.guests) {
    store.guests.set(guest.guestId, { ...guest, knownChatIds: [...guest.knownChatIds], knownPhones: [...guest.knownPhones], knownEmails: [...guest.knownEmails], knownVkIds: [...guest.knownVkIds] });
    for (const chatId of guest.knownChatIds) store.byTelegramId.set(chatId, guest.guestId);
    for (const vkId of guest.knownVkIds) store.byVkId.set(vkId, guest.guestId);
    for (const phone of guest.knownPhones) store.byVerifiedPhone.set(phone, guest.guestId);
  }
  for (const binding of raw.bindings) {
    store.bindings.set(`${binding.channel}\0${binding.externalRef}`, binding);
  }
  store.conflicts.push(...raw.conflicts);
  return store;
}

export function decideOwnerAction(
  mode: OwnerAuthorityMode,
  action: 'create' | 'update' | 'cancel' | 'restore' | 'write_outbound' | 'disable_external',
  exception?: CircuitExceptionKind | null,
): OwnerDecision {
  if (action === 'write_outbound') return 'blocked';
  if (exception) return 'escalate';
  if (mode === 'red') return 'confirm_required';
  if (mode === 'yellow' && (action === 'cancel' || action === 'disable_external')) return 'review';
  return 'auto';
}

/**
 * In-memory Live Core completeness engine. Persistence is a JSON snapshot so
 * process restart can be proven without touching production databases.
 */
export class AsiLiveCoreOfflineCircuit {
  readonly accountId: string;
  readonly propertyId: string;
  private bookings = new Map<string, CircuitBooking>();
  private appliedEventKeys = new Map<string,string>();
  private availability = new Map<string, { status: AvailabilityStatus; bookingId: string | null }>();
  private rates: ChannelLiveCalendarDay[] = [];
  private journal: CircuitJournalEntry[] = [];
  private cursor: ChannelLiveCommittedCursor | null = null;
  private lastBatchHash: string | null = null;
  private lastBatch: ChannelLiveIncrementalBatch | null = null;
  private runningSync = false;
  private runningSyncStartedAt: string | null = null;
  private disconnected = false;
  private queuedEvents: CircuitBookingEvent[] = [];
  private cutover: CutoverPhase = 'idle';
  private cleanBookingComparison: string | null = null;
  private ownerMode: OwnerAuthorityMode = 'green';
  private confirmedActions = new Set<string>();
  private outboundWrites = 0;
  private networkCalls = 0;
  private guestMemory = new Map<string, GuestMemoryRecord>();
  private identity: ChannelIdentityStore = createChannelIdentityStore();
  private payouts: ChannelPayoutRecord[] = [];
  private clock: () => string;

  constructor(input: {
    accountId: string;
    propertyId: string;
    ownerMode?: OwnerAuthorityMode;
    now?: () => string;
  }) {
    this.accountId = input.accountId;
    this.propertyId = input.propertyId;
    this.ownerMode = input.ownerMode ?? 'green';
    this.clock = input.now ?? (() => new Date().toISOString());
  }

  setOwnerMode(mode: OwnerAuthorityMode): void {
    this.ownerMode = mode;
    this.note('owner_policy', `Режим полномочий владельца: ${mode}`);
  }

  confirmAction(idempotencyKey: string): void {
    this.confirmedActions.add(idempotencyKey);
  }

  getJournal(): CircuitJournalEntry[] {
    return [...this.journal];
  }

  getBookings(): CircuitBooking[] {
    return [...this.bookings.values()];
  }

  getAvailability(propertyId: string, date: string): AvailabilityStatus {
    return this.availability.get(occupancyKey(propertyId, date))?.status ?? 'open';
  }

  getRates(): ChannelLiveCalendarDay[] {
    return [...this.rates];
  }

  getCutoverPhase(): CutoverPhase {
    return this.cutover;
  }

  getOutboundWriteCount(): number {
    return this.outboundWrites;
  }

  getNetworkCallCount(): number {
    return this.networkCalls;
  }

  isRunningSync(): boolean {
    return this.runningSync;
  }

  isDisconnected(): boolean {
    return this.disconnected;
  }

  getGuestMemory(accountId: string, guestId: string): GuestMemoryRecord | null {
    if (accountId !== this.accountId) return null;
    return this.guestMemory.get(guestId) ?? null;
  }

  getIdentityConflicts(): IdentityConflictRecord[] {
    return [...this.identity.conflicts];
  }

  ingestRates(days: ChannelLiveCalendarDay[]): void {
    const byKey = new Map(this.rates.map((item) => [`${item.externalObjectId}\0${item.date}`, item]));
    for (const day of days) {
      byKey.set(`${day.externalObjectId}\0${day.date}`, day);
    }
    this.rates = [...byKey.values()];
  }

  async rejectOutboundWrites(): Promise<void> {
    this.outboundWrites += 1;
    this.note('write_attempt', 'Попытка записи тарифов или доступности отклонена.', 'write_attempt');
    return rejectLiveCoreOutboundWrite('prices');
  }

  beginSync(): { ok: true } | { ok: false; code: 'sync_already_running' } {
    if (this.runningSync) return { ok: false, code: 'sync_already_running' };
    this.runningSync = true;
    this.runningSyncStartedAt = this.clock();
    this.note('sync_start', 'Начат офлайн-цикл синхронизации.');
    return { ok: true };
  }

  completeSync(cursor: ChannelLiveCommittedCursor, batch?: ChannelLiveIncrementalBatch): void {
    this.runningSync = false;
    this.runningSyncStartedAt = null;
    this.cursor = cursor;
    if (batch) {
      this.lastBatch = batch;
      this.lastBatchHash = computeIncrementalBatchHash(batch);
    }
    this.note('sync_complete', 'Офлайн-цикл синхронизации завершён.');
  }

  crashSync(): void {
    this.note('sync_crash', 'Имитация сбоя процесса во время running sync.');
  }

  recoverStaleSync(nowMs?: number): { recovered: boolean; running: boolean } {
    if (!this.runningSync) return { recovered: false, running: false };
    const started = this.runningSyncStartedAt ? Date.parse(this.runningSyncStartedAt) : 0;
    const now = nowMs ?? Date.parse(this.clock());
    if (Number.isFinite(started) && now - started >= STALE_SYNC_MS) {
      this.runningSync = false;
      this.runningSyncStartedAt = null;
      this.note('stale_sync_recovered', 'Зависший цикл сброшен. Второй running не оставлен.', 'stale_sync');
      return { recovered: true, running: false };
    }
    return { recovered: false, running: true };
  }

  disconnect(): void {
    this.disconnected = true;
    this.note('disconnect', 'Потеря связи с источником. События ставятся в очередь.', 'disconnect');
  }

  reconnect(): void {
    this.disconnected = false;
    this.note('reconnect', 'Связь восстановлена.');
  }

  recoverAfterDisconnect(): ApplyResult[] {
    const queued = [...this.queuedEvents];
    this.queuedEvents = [];
    return queued.map((event) => this.applyEvent(event));
  }

  applyEvent(event: CircuitBookingEvent): ApplyResult {
    if (this.disconnected) {
      this.queuedEvents.push(event);
      this.note('queued_while_disconnected', `Событие ${event.externalBookingId} отложено.`, undefined, event.externalBookingId);
      return {
        accepted: false,
        replayed: false,
        conflict: false,
        skipped: true,
        decision: 'review',
        message: 'queued_while_disconnected',
      };
    }

    const key = event.idempotencyKey ?? `${event.channel}:${event.externalBookingId}:${event.op}:${event.checkInDate}:${event.checkOutDate}:${event.status}`;
    const existing = this.bookings.get(event.externalBookingId);
    // Existing legacy IDs are not globally source-qualified. Reject a
    // conflicting channel rather than overwrite or cancel its booking.
    if(existing && existing.channel!==event.channel)return {accepted:false,replayed:false,conflict:true,skipped:true,decision:'escalate',message:'booking_channel_scope_conflict'};
    if(existing && event.propertyId!==existing.propertyId)
      return {accepted:false,replayed:false,conflict:true,skipped:true,decision:'escalate',message:'booking_property_scope_conflict'};
    const replay=():ApplyResult=>({accepted:true,replayed:true,conflict:false,skipped:true,decision:'auto',booking:existing,message:'stale_event_no_replay'});
    const reject=(message:string):ApplyResult=>({accepted:false,replayed:false,conflict:false,skipped:true,decision:'review',message});
    if((event.op==='cancelled')!==(event.status==='cancelled')||(event.status==='restored'&&event.op!=='restored'))return reject('booking_status_operation_conflict');
    if(event.externalRevision!==undefined&&(!Number.isSafeInteger(event.externalRevision)||event.externalRevision<0))return reject('invalid_external_revision');
    if(event.contactRevision!==undefined&&(!Number.isSafeInteger(event.contactRevision)||event.contactRevision<0))return reject('invalid_contact_revision');
    const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
    const stateDigest=(v:CircuitBooking)=>digest([v.channel,v.externalBookingId,v.propertyId,v.status,v.checkInDate,v.checkOutDate,v.corporate??false,v.grossMinor??null,v.commissionMinor??null,v.payoutMinor??null]);
    const contactDigest=(v:CircuitBooking)=>digest([v.channel,v.externalBookingId,v.propertyId,v.guestSafeName??null,v.guestContactRef??null]);
    // Missing contact fields mean no observation, not an instruction to erase
    // a known contact. An independent revision is never inferred from delivery order.
    event={...event,guestSafeName:event.guestSafeName??existing?.guestSafeName,guestContactRef:event.guestContactRef??existing?.guestContactRef};
    const priorStateHash=existing?stateDigest(existing):null;
    const priorContactHash=existing?contactDigest(existing):null;
    const incomingContactRevision=event.contactRevision;
    const priorContactRevision=existing?.contactRevision;
    const freshContactRevision=incomingContactRevision!==undefined&&(priorContactRevision===undefined||incomingContactRevision>priorContactRevision);
    const staleBooking=existing?.externalRevision!==undefined&&(event.externalRevision===undefined||event.externalRevision<=existing.externalRevision);
    const historicalBooking=Boolean(existing&&event.externalRevision===undefined&&stateDigest(event)!==priorStateHash&&this.appliedEventKeys.has('booking-state:'+stateDigest(event)));
    // A newer contact observation is independent of the booking watermark.
    // Retain every booking field, including terminal status and financial data.
    const contactOnly=Boolean(existing&&(staleBooking||historicalBooking)&&freshContactRevision);
    if(existing&&(staleBooking||historicalBooking)){
      if(!freshContactRevision)return replay();
      event={...existing,op:'updated',idempotencyKey:event.idempotencyKey,guestSafeName:event.guestSafeName,guestContactRef:event.guestContactRef,contactRevision:incomingContactRevision};
    }
    if(!contactOnly){
    if(existing?.status==='cancelled'&&event.status!=='cancelled'){
      // A routine, late observation is not permission to reopen a terminal stay.
      // A source revision, explicit restored status, or owner-confirmed/manual
      // restore is required; inferred restored labels alone are insufficient.
      if(event.op!=='restored'||(event.status!=='restored'&&event.externalRevision===undefined&&event.channel!=='manual'&&!this.confirmedActions.has(key)))return replay();
    }
    if(existing&&existing.status!=='new'&&existing.status!=='unknown'&&event.status==='new')return replay();
    if(existing&&existing.status!=='unknown'&&event.status==='unknown')return reject('booking_status_unknown_transition');
    }
    const stateHash=stateDigest(event);
    const newContactHash=contactDigest(event);
    const contactChanged=priorContactHash!==newContactHash;
    // Even a fresh booking revision cannot overwrite an equal, older or
    // absent contact revision once a contact watermark is established.
    if(existing&&!freshContactRevision&&(priorContactRevision!==undefined||(contactChanged&&this.appliedEventKeys.has('contact-state:'+newContactHash)))){
      if(contactChanged&&stateHash===priorStateHash&&event.externalRevision===existing.externalRevision)return replay();
      event={...event,guestSafeName:existing.guestSafeName,guestContactRef:existing.guestContactRef,contactRevision:priorContactRevision};
    }else event={...event,contactRevision:freshContactRevision?incomingContactRevision:priorContactRevision??incomingContactRevision};
    event.contactPayloadHash=contactDigest(event);
    const eventDigest=digest([stateHash,event.contactPayloadHash,event.externalRevision??null,event.contactRevision??null]);
    const explicitKey=event.idempotencyKey?JSON.stringify([event.channel,event.externalBookingId,event.idempotencyKey]):null;
    if(explicitKey&&this.appliedEventKeys.has(explicitKey)){
      if(this.appliedEventKeys.get(explicitKey)!==eventDigest)return {...reject('event_key_payload_conflict'),conflict:true};
      return replay();
    }
    const remember=()=>{
      if(explicitKey)this.appliedEventKeys.set(explicitKey,eventDigest);
      if(priorStateHash)this.appliedEventKeys.set('booking-state:'+priorStateHash,priorStateHash);
      if(priorContactHash)this.appliedEventKeys.set('contact-state:'+priorContactHash,priorContactHash);
      this.appliedEventKeys.set('booking-state:'+stateHash,stateHash);
      this.appliedEventKeys.set('contact-state:'+event.contactPayloadHash!,event.contactPayloadHash!);
    };
    if(event.status!=='cancelled'&&datesExclusive(event.checkInDate,event.checkOutDate).length===0)return reject('invalid_booking_dates');
    const changeKind = classifyBookingChange(existing?.status, event.status);
    const decision = decideOwnerAction(
      this.ownerMode,
      contactOnly ? 'update' : event.op === 'cancelled' || event.status === 'cancelled' ? 'cancel' : event.op === 'created' ? 'create' : event.op === 'restored' ? 'restore' : 'update',
    );
    if ((decision === 'confirm_required'||decision==='review') && !this.confirmedActions.has(key)) {
      this.note('owner_confirm_required', `Нужно подтверждение владельца для ${event.op}.`, undefined, event.externalBookingId);
      return { accepted: false, replayed: false, conflict: false, skipped: true, decision, message: 'confirm_required' };
    }
    if(decision==='confirm_required'||decision==='review')this.confirmedActions.delete(key);
    if (decision === 'blocked') {
      return { accepted: false, replayed: false, conflict: false, skipped: true, decision, message: 'blocked_by_policy' };
    }

    if (containsForbiddenGuestMemoryContent(event.guestSafeName)) {
      this.note('forbidden_memory', 'Импорт отклонён: запрещённое содержимое в данных гостя.', 'forbidden_memory', event.externalBookingId);
      return {
        accepted: false,
        replayed: false,
        conflict: false,
        skipped: true,
        decision: 'escalate',
        message: 'forbidden_sensitive_memory_content',
      };
    }

    if (existing && existing.status === event.status
      && existing.checkInDate === event.checkInDate
      && existing.checkOutDate === event.checkOutDate
      && existing.externalRevision === event.externalRevision
      && existing.guestSafeName===event.guestSafeName && existing.guestContactRef===event.guestContactRef
      && existing.corporate===event.corporate && existing.contactRevision===event.contactRevision
      && existing.grossMinor===event.grossMinor && existing.commissionMinor===event.commissionMinor && existing.payoutMinor===event.payoutMinor) {
      remember();
      this.note('idempotent_replay', `Повтор ${event.externalBookingId} без побочного эффекта.`, undefined, event.externalBookingId);
      return { accepted: true, replayed: true, conflict: false, skipped: false, decision, booking: existing, message: 'replay' };
    }

    if(contactOnly&&existing){
      const next={...existing,guestSafeName:event.guestSafeName,guestContactRef:event.guestContactRef,contactRevision:event.contactRevision,contactPayloadHash:event.contactPayloadHash};
      this.bookings.set(existing.externalBookingId,next);
      remember();
      this.note('contact_updated',`Обновлены контактные данные ${existing.externalBookingId}.`,undefined,existing.externalBookingId);
      return {accepted:true,replayed:false,conflict:false,skipped:false,decision,booking:next,message:'contact_updated'};
    }

    if (event.op === 'cancelled' || event.status === 'cancelled') {
      if (!existing) {
        return { accepted: false, replayed: false, conflict: false, skipped: true, decision, message: 'cancel_missing' };
      }
      this.releaseOccupancy(existing);
      const cancelled = { ...existing, externalRevision:event.externalRevision??existing.externalRevision, guestSafeName:event.guestSafeName,guestContactRef:event.guestContactRef,contactRevision:event.contactRevision,contactPayloadHash:event.contactPayloadHash,status: 'cancelled' as const, changeKind: 'cancelled' as const };
      this.bookings.set(existing.externalBookingId, cancelled);
      remember();
      this.note('cancelled', `Отмена ${existing.externalBookingId}.`, undefined, existing.externalBookingId);
      return { accepted: true, replayed: false, conflict: false, skipped: false, decision, booking: cancelled, message: 'cancelled' };
    }

    const next: CircuitBooking = {
      ...event,
      guestId:existing?.guestId??null,
      propertyId: event.propertyId || this.propertyId,
      changeKind,
    };
    const conflict = this.findOccupancyConflict(next, existing?.externalBookingId);
    if (conflict) {
      this.note('overbooking', `Конфликт дат ${next.externalBookingId} с ${conflict.externalBookingId}.`, 'overbooking', next.externalBookingId);
      return {
        accepted: false,
        replayed: false,
        conflict: true,
        skipped: true,
        decision: 'escalate',
        message: 'availability_conflict',
      };
    }

    if (existing) this.releaseOccupancy(existing);
    this.holdOccupancy(next);
    this.bookings.set(next.externalBookingId, next);
    remember();
    this.note(event.op, `Принято ${event.op} ${next.externalBookingId}.`, undefined, next.externalBookingId);
    return { accepted: true, replayed: false, conflict: false, skipped: false, decision, booking: next, message: event.op };
  }

  /** Synchronous in-memory transaction for the offline circuit only. No DB or external I/O. */
  applySnapshotAtomically(events: CircuitBookingEvent[], apply: (event:CircuitBookingEvent)=>ApplyResult = event=>this.applyEvent(event)): ApplyResult[] {
    const prior=structuredClone(this.snapshot());
    const confirmed=new Set(this.confirmedActions);
    const lastBatch=this.lastBatch, comparison=this.cleanBookingComparison;
    const rollback=()=>{this.hydrate(prior);this.confirmedActions=confirmed;this.lastBatch=lastBatch;this.cleanBookingComparison=comparison;};
    try {
      const indexed=events.map((event,index)=>({event,index}));
      if(new Set(events.map(e=>e.externalBookingId)).size===events.length)indexed.sort((a,b)=>Number(b.event.status==='cancelled')-Number(a.event.status==='cancelled'));
      const results:ApplyResult[]=Array(events.length);
      for(const {event,index} of indexed)results[index]=apply(event);
      if(results.some(r=>!r.accepted||r.conflict)){
        rollback();
        return results.map(r=>r.accepted?{...r,accepted:false,skipped:true,booking:undefined,message:'snapshot_rolled_back'}:r);
      }
      return results;
    } catch(error){rollback();throw error;}
  }

  applyIncrementalBatch(batch: ChannelLiveIncrementalBatch, channel = 'manual'): ApplyResult[] {
    const protocol = this.assertCursor(batch);
    if (protocol === 'replay') {
      this.note('cursor_replay', 'Повтор cursor без побочных эффектов.');
      return [{ accepted: true, replayed: true, conflict: false, skipped: false, decision: 'auto', message: 'replay' }];
    }
    const prior={bookings:new Map(this.bookings),availability:new Map(this.availability),rates:this.rates,queuedEvents:[...this.queuedEvents],confirmedActions:new Set(this.confirmedActions),journalLength:this.journal.length,appliedEventKeys:new Map(this.appliedEventKeys)};
    this.ingestRates(batch.pricing);
    const indexed=batch.bookings.map((booking,index)=>({booking,index}));
    // Free cancelled inventory first only for distinct booking IDs; preserve
    // the provider's original event ordering when one ID appears repeatedly.
    if(new Set(indexed.map(x=>x.booking.externalBookingId)).size===indexed.length)
      indexed.sort((a,b)=>Number(b.booking.status==='cancelled'||b.booking.changeKind==='cancelled')-Number(a.booking.status==='cancelled'||a.booking.changeKind==='cancelled'));
    const results:ApplyResult[]=Array(indexed.length);
    for(const {booking,index} of indexed) results[index]=this.applyEvent({
      op: booking.changeKind === 'cancelled' ? 'cancelled'
        : booking.changeKind === 'restored' ? 'restored'
          : booking.changeKind === 'created' ? 'created'
            : 'updated',
      externalBookingId: booking.externalBookingId,
      propertyId: this.propertyId,
      checkInDate: booking.checkInDate ?? '',
      checkOutDate: booking.checkOutDate ?? '',
      status: booking.status,
      changeKind: booking.changeKind,
      guestSafeName: booking.guestSafeName,
      guestContactRef: booking.guestContactRef,
      externalRevision: booking.externalRevision,
      contactRevision: booking.contactRevision,
      channel,
    });
    if (results.some((item) => item.conflict || !item.accepted)) {
      this.bookings=prior.bookings;this.availability=prior.availability;this.rates=prior.rates;
      this.queuedEvents=prior.queuedEvents;this.confirmedActions=prior.confirmedActions;
      this.journal.length=prior.journalLength;this.appliedEventKeys=prior.appliedEventKeys;
      this.note('batch_rolled_back','Rejected incremental batch; no booking or rate committed.');
      return results.map(item=>item.accepted?{...item,accepted:false,booking:undefined,skipped:true,message:'batch_rolled_back'}:item);
    }
    this.lastBatch = batch;
    this.lastBatchHash = computeIncrementalBatchHash(batch);
    this.cursor = {
      stream: 'incremental',
      checkpoint: batch.nextCursor.checkpoint ?? '',
      batchHash: this.lastBatchHash,
      updatedAt: this.clock(),
      sourceRunId: 'offline-circuit',
    };
    return results;
  }

  replayLastBatch(): ApplyResult[] {
    if (!this.lastBatch) return [];
    return this.applyIncrementalBatch(this.lastBatch);
  }

  dualRunCompare(external: CircuitBooking[]): {
    diffs: DualRunDiff[];
    wroteOutbound: false;
    journaled: number;
  } {
    const diffs: DualRunDiff[] = [];
    const externalIds = new Set(external.map((item) => item.externalBookingId));
    for (const row of external) {
      const local = this.bookings.get(row.externalBookingId);
      if (!local) {
        diffs.push({
          externalBookingId: row.externalBookingId,
          field: 'presence',
          externalValue: row.status,
          asiValue: null,
        });
        continue;
      }
      for (const field of ['status', 'checkInDate', 'checkOutDate', 'propertyId', 'channel'] as const) {
        if (String(local[field] ?? '') !== String(row[field] ?? '')) {
          diffs.push({
            externalBookingId: row.externalBookingId,
            field,
            externalValue: String(row[field] ?? ''),
            asiValue: String(local[field] ?? ''),
          });
        }
      }
    }
    for (const local of this.bookings.values()) {
      if (!externalIds.has(local.externalBookingId)) {
        diffs.push({
          externalBookingId: local.externalBookingId,
          field: 'presence',
          externalValue: null,
          asiValue: local.status,
        });
      }
    }
    for (const diff of diffs) {
      this.note('dual_run_diff', `Расхождение ${diff.externalBookingId}.${diff.field}.`);
    }
    this.cleanBookingComparison = diffs.length === 0 && this.cutover === 'dual_run'
      ? this.bookingComparisonFingerprint() : null;
    return { diffs, wroteOutbound: false, journaled: diffs.length };
  }

  private bookingComparisonFingerprint(): string {
    return createHash('sha256').update(JSON.stringify(this.getBookings()
      .map(b => [b.externalBookingId,b.propertyId,b.channel,b.status,b.checkInDate,b.checkOutDate])
      .sort((a,b) => String(a[0]).localeCompare(String(b[0]))))).digest('hex');
  }

  importFromExternalCm(bookings: CircuitBooking[]): void {
    for (const booking of bookings) {
      this.applyEvent({ ...booking, op: booking.status === 'cancelled' ? 'cancelled' : 'created' });
    }
    this.cutover = 'imported';
    this.note('cutover_import', 'Импорт со стороннего МК выполнен.');
  }

  enterDualRun(): void {
    if (this.cutover !== 'imported' && this.cutover !== 'reconciled' && this.cutover !== 'rolled_back') {
      throw new Error('dual_run_requires_import');
    }
    this.cleanBookingComparison = null;
    this.cutover = 'dual_run';
    this.note('cutover_dual_run', 'Dual-run: ASI читает, наружу не пишет.');
  }

  acceptEquivalence(): void {
    if (this.cutover !== 'dual_run') throw new Error('accept_requires_dual_run');
    if (!this.cleanBookingComparison || this.cleanBookingComparison !== this.bookingComparisonFingerprint()) throw new Error('clean_comparison_required');
    this.cutover = 'accepted';
    this.note('cutover_accepted', 'Эквивалентность dual-run принята владельцем.');
  }

  disableExternalCm(): { ok: boolean; code?: string } {
    const decision = decideOwnerAction(this.ownerMode, 'disable_external');
    if (this.cutover !== 'accepted' || !this.cleanBookingComparison || this.cleanBookingComparison !== this.bookingComparisonFingerprint()) {
      this.note('cutover_blocked', 'Отключение внешнего МК до приёмки запрещено.');
      return { ok: false, code: 'acceptance_required' };
    }
    if (decision === 'confirm_required'||decision==='review') {
      return { ok: false, code: 'confirm_required' };
    }
    this.cutover = 'external_disabled';
    this.note('cutover_external_disabled', 'Внешний МК отключён после приёмки. Откат доступен.');
    return { ok: true };
  }

  rollbackCutover(): void {
    this.cleanBookingComparison = null;
    this.cutover = 'rolled_back';
    this.note('cutover_rollback', 'Откат: внешний МК снова источник, ASI write остаётся выключенным.');
  }

  recordPayout(row: Omit<ChannelPayoutRecord, 'expectedPayoutMinor'> & { expectedPayoutMinor?: number }): void {
    const expected = row.expectedPayoutMinor ?? (row.grossMinor - row.commissionMinor);
    this.payouts.push({ ...row, expectedPayoutMinor: expected });
  }

  reconcilePayouts(): { mismatches: ChannelPayoutRecord[]; journaled: number } {
    const mismatches = this.payouts.filter((row) => row.payoutMinor !== row.expectedPayoutMinor);
    for (const row of mismatches) {
      this.note('payout_mismatch', `Расхождение выплаты ${row.channel}:${row.bookingId}.`, 'payout_mismatch', row.bookingId);
    }
    return { mismatches, journaled: mismatches.length };
  }

  channelEfficiency(): Array<{
    channel: string;
    bookings: number;
    nights: number;
    grossMinor: number;
    commissionMinor: number;
    netMinor: number;
  }> {
    const byChannel = new Map<string, { bookings: number; nights: number; grossMinor: number; commissionMinor: number }>();
    for (const booking of this.bookings.values()) {
      if (booking.status === 'cancelled') continue;
      const current = byChannel.get(booking.channel) ?? { bookings: 0, nights: 0, grossMinor: 0, commissionMinor: 0 };
      current.bookings += 1;
      current.nights += datesExclusive(booking.checkInDate, booking.checkOutDate).length;
      current.grossMinor += booking.grossMinor ?? 0;
      current.commissionMinor += booking.commissionMinor ?? 0;
      byChannel.set(booking.channel, current);
    }
    return [...byChannel.entries()].map(([channel, value]) => ({
      channel,
      ...value,
      netMinor: value.grossMinor - value.commissionMinor,
    }));
  }

  linkImportedBookingToGuest(input: {
    bookingId: string;
    evidence: VerifiedIdentityEvidence;
  }): {
    status: 'linked' | 'created' | 'conflict' | 'unverified' | 'forbidden';
    guestId?: string;
    stayCount?: number;
    conflict?: IdentityConflictRecord;
  } {
    const booking = this.bookings.get(input.bookingId);
    if (!booking) return { status: 'unverified' };
    if (containsForbiddenGuestMemoryContent(booking.guestSafeName) || containsForbiddenGuestMemoryContent(input.evidence.guestSafeName)) {
      this.note('forbidden_memory', 'Память не обновлена: запрещённое содержимое.', 'forbidden_memory', input.bookingId);
      return { status: 'forbidden' };
    }
    const candidateIdentity=structuredClone(this.identity);
    const bound = bindVerifiedChannelIdentity(candidateIdentity, {
      ...input.evidence,
      channel: input.evidence.channel ?? booking.channel,
      externalRef: input.evidence.externalRef ?? booking.guestContactRef ?? booking.externalBookingId,
      guestSafeName: input.evidence.guestSafeName ?? booking.guestSafeName,
    });
    if (bound.status === 'conflict') {
      this.identity=candidateIdentity;
      this.note('identity_conflict', 'Профили не объединены.', 'identity_conflict', input.bookingId);
      return bound;
    }
    if (bound.status !== 'linked' && bound.status !== 'created') {
      this.note('unverified_identity', 'OTA-ссылка без проверки не читает чужую память.', undefined, input.bookingId);
      return bound;
    }
    const guestId = bound.guestId!;
    if(booking.guestId&&booking.guestId!==guestId){
      const conflict:IdentityConflictRecord={at:this.clock(),reason:'ambiguous_contact',existingGuestId:booking.guestId,candidateGuestId:guestId,channel:input.evidence.channel??booking.channel,externalRef:input.evidence.externalRef??undefined};
      this.identity.conflicts.push(conflict);
      this.note('identity_conflict','Повторная привязка требует ручной сверки.','identity_conflict',input.bookingId);
      return {status:'conflict',conflict};
    }
    this.identity=candidateIdentity;
    const memory = this.guestMemory.get(guestId) ?? {
      guestId,
      accountId: this.accountId,
      stayCount: 0,
      lastStayAt: null,
      events: [],
    };
    if (booking.status !== 'cancelled'&&!memory.events.some(e=>e.type==='booking_verified'&&e.bookingReference===booking.externalBookingId)) {
      memory.stayCount += 1;
      if(!memory.lastStayAt||booking.checkInDate>memory.lastStayAt)memory.lastStayAt = booking.checkInDate;
      memory.events.push({ type: 'booking_verified', bookingReference: booking.externalBookingId });
    }
    this.guestMemory.set(guestId, memory);
    booking.guestId = guestId;
    this.bookings.set(booking.externalBookingId, booking);
    this.note('guest_linked', `Бронь связана с памятью гостя ${guestId}.`, undefined, input.bookingId);
    return { status: bound.status, guestId, stayCount: memory.stayCount };
  }

  snapshot(): CircuitSnapshot {
    return {
      schemaVersion: OFFLINE_CIRCUIT_SCHEMA_VERSION,
      accountId: this.accountId,
      propertyId: this.propertyId,
      bookings: this.getBookings(),
      availability: [...this.availability.entries()].map(([key, value]) => {
        const [propertyId, date] = key.split('\0');
        return { propertyId, date, status: value.status, bookingId: value.bookingId };
      }),
      rates: this.getRates(),
      journal: this.getJournal(),
      cursor: this.cursor,
      lastBatchHash: this.lastBatchHash,
      runningSync: this.runningSync,
      runningSyncStartedAt: this.runningSyncStartedAt,
      disconnected: this.disconnected,
      queuedEvents: [...this.queuedEvents],
      cutover: this.cutover,
      ownerMode: this.ownerMode,
      outboundWrites: this.outboundWrites,
      networkCalls: this.networkCalls,
      guestMemory: [...this.guestMemory.values()],
      identity: serializeIdentityStore(this.identity),
      payouts: [...this.payouts],
      appliedEventKeys:[...this.appliedEventKeys],
    };
  }

  static restore(snapshot: CircuitSnapshot, now?: () => string): AsiLiveCoreOfflineCircuit {
    const circuit = new AsiLiveCoreOfflineCircuit({
      accountId: snapshot.accountId,
      propertyId: snapshot.propertyId,
      ownerMode: snapshot.ownerMode,
      now,
    });
    circuit.hydrate(snapshot);
    return circuit;
  }

  private hydrate(snapshot: CircuitSnapshot): void {
    this.bookings = new Map(snapshot.bookings.map((item) => [item.externalBookingId, item]));
    this.availability = new Map(snapshot.availability.map((item) => [
      occupancyKey(item.propertyId, item.date),
      { status: item.status, bookingId: item.bookingId },
    ]));
    this.rates = [...snapshot.rates];
    this.journal = [...snapshot.journal];
    this.cursor = snapshot.cursor;
    this.lastBatchHash = snapshot.lastBatchHash;
    this.runningSync = snapshot.runningSync;
    this.runningSyncStartedAt = snapshot.runningSyncStartedAt;
    this.disconnected = snapshot.disconnected;
    this.queuedEvents = [...snapshot.queuedEvents];
    this.cutover = snapshot.cutover;
    this.ownerMode = snapshot.ownerMode;
    this.outboundWrites = snapshot.outboundWrites;
    this.networkCalls = snapshot.networkCalls;
    this.guestMemory = new Map(snapshot.guestMemory.map((item) => [item.guestId, item]));
    this.identity = restoreIdentityStore(snapshot.identity);
    this.payouts = [...snapshot.payouts];
    this.appliedEventKeys=new Map(snapshot.appliedEventKeys??[]);
  }

  private assertCursor(batch: ChannelLiveIncrementalBatch): 'advance' | 'replay' {
    const next = batch.nextCursor.checkpoint ?? '';
    if (!next) throw Object.assign(new Error('nextCursor обязателен.'), { code: 'cursor_protocol_violation' });
    if (!this.cursor) {
      if (batch.currentCursor != null) {
        throw Object.assign(new Error('currentCursor должен быть null при первом batch.'), { code: 'cursor_protocol_violation' });
      }
      return 'advance';
    }
    if (next === this.cursor.checkpoint) {
      const hash = computeIncrementalBatchHash(batch);
      if (this.cursor.batchHash && hash === this.cursor.batchHash) return 'replay';
      throw Object.assign(new Error('Повторный nextCursor с другим содержимым batch.'), { code: 'cursor_replay_mismatch' });
    }
    const current = batch.currentCursor?.checkpoint ?? '';
    if (current !== this.cursor.checkpoint) {
      throw Object.assign(new Error('currentCursor не совпадает с committed cursor.'), { code: 'cursor_protocol_violation' });
    }
    return 'advance';
  }

  private findOccupancyConflict(next: CircuitBooking, ignoreId?: string): CircuitBooking | null {
    if (next.status === 'cancelled') return null;
    const days = datesExclusive(next.checkInDate, next.checkOutDate);
    for (const date of days) {
      const held = this.availability.get(occupancyKey(next.propertyId, date));
      if (held?.status === 'booked' && held.bookingId && held.bookingId !== ignoreId) {
        return this.bookings.get(held.bookingId) ?? null;
      }
    }
    return null;
  }

  private holdOccupancy(booking: CircuitBooking): void {
    for (const date of datesExclusive(booking.checkInDate, booking.checkOutDate)) {
      this.availability.set(occupancyKey(booking.propertyId, date), {
        status: 'booked',
        bookingId: booking.externalBookingId,
      });
    }
  }

  private releaseOccupancy(booking: CircuitBooking): void {
    for (const date of datesExclusive(booking.checkInDate, booking.checkOutDate)) {
      const key = occupancyKey(booking.propertyId, date);
      const held = this.availability.get(key);
      if (held?.bookingId === booking.externalBookingId) {
        this.availability.set(key, { status: 'open', bookingId: null });
      }
    }
  }

  private note(kind: string, message: string, code?: string, bookingId?: string): void {
    this.journal.push({
      at: this.clock(),
      kind,
      code,
      message,
      bookingId,
      wroteOutbound: false,
    });
  }
}

export function assertLiveCoreSafetyInvariants(): {
  writePrices: false;
  writeAvailability: false;
  realOtaPublishingEnabled: false;
  placeholderRealApi: false;
  otaCandidatesConnected: false;
  writesDisabledCode: typeof CHANNEL_MANAGER_WRITES_DISABLED_CODE;
} {
  for (const id of TRANSITIONAL_CHANNEL_MANAGER_SOURCES) {
    if (CHANNEL_PROVIDER_ADAPTERS[id]?.supports_real_api !== false) {
      throw new Error(`${id} must keep supports_real_api=false`);
    }
    const adapter = createTransitionalChannelManagerAdapter(id);
    if (adapter.capabilities.writePrices || adapter.capabilities.writeAvailability) {
      throw new Error(`${id} must keep write flags false`);
    }
  }
  for (const candidate of ASI_OTA_QUOTA_CANDIDATES) {
    const adapter = createOtaQuotaAdapter(candidate.id);
    if (adapter.connected || adapter.supportsRealApi) {
      throw new Error(`${candidate.id} must not be declared connected`);
    }
  }
  if (REAL_OTA_PUBLISHING_ENABLED !== false) {
    throw new Error('realOtaPublishingEnabled must stay false');
  }
  return {
    writePrices: false,
    writeAvailability: false,
    realOtaPublishingEnabled: false,
    placeholderRealApi: false,
    otaCandidatesConnected: false,
    writesDisabledCode: CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  };
}

export function batchHash(batch: ChannelLiveIncrementalBatch): string {
  return computeIncrementalBatchHash(batch);
}

export function fingerprintSnapshot(snapshot: CircuitSnapshot): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
