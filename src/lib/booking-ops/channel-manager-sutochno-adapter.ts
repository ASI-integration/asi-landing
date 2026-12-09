/**
 * Sutochno.ru offline Live Core adapter. Uses the public iCal occupancy
 * contract through SimulatedSutochnoTransport. Real HTTP, credentials and
 * outbound live writes stay off.
 */
import {
  SUTOCHNO_ACCOUNT_SCOPE_MISMATCH_CODE,
  SUTOCHNO_DISCONNECTED_CODE,
  SUTOCHNO_FINANCE_NOT_IN_CONTRACT_CODE,
  SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE,
  SUTOCHNO_RATE_LIMIT_CODE,
  SUTOCHNO_RETRYABLE_UPSTREAM_CODE,
  assertMassAvailabilityConfirmed,
  rejectUnofficialSutochnoMethod,
  sutochnoExclusiveEndDays,
  type SutochnoIcalOccupancyDocument,
  type SutochnoListing,
  type SutochnoMassAvailabilitySafety,
  type SutochnoSyncKeyBinding,
} from './channel-manager-sutochno-contract';
import {
  SimulatedSutochnoTransport,
  rejectSutochnoSecondTariff,
  type SimulatedSutochnoTransportOptions,
} from './channel-manager-sutochno-simulated-transport';
import {
  parseSutochnoIcal,
  serializeSutochnoIcal,
} from './channel-manager-sutochno-schema-validator';
import {
  classifyBookingChange,
  createOfflineSnapshotHistory,
  normalizeExternalBookingStatus,
  rejectLiveCoreOutboundWrite,
  type ChannelLiveAdapterIdentity,
  type ChannelLiveBookingChangeKind,
  type ChannelLiveCalendarDay,
  type ChannelLiveCapabilities,
  type ChannelLiveExternalBooking,
  type ChannelLiveExternalProperty,
  type ChannelLiveIncrementalBatch,
  type ChannelLiveInitialSnapshot,
  type ChannelLiveProviderCursor,
  type ChannelManagerLiveCoreAdapter,
  type NormalizedExternalBookingStatus,
} from './channel-manager-live-core';

export const SUTOCHNO_OFFLINE_ADAPTER_ID = 'sutochno' as const;

export const SUTOCHNO_OFFLINE_CAPABILITIES: ChannelLiveCapabilities = {
  listExternalProperties: true,
  initialBookingSnapshot: true,
  calendarSnapshot: true,
  incrementalCursor: true,
  webhooks: false,
  writePrices: false,
  writeAvailability: false,
};

export type SutochnoListingMap = Record<string, string>;
type SutochnoMappingResult =
  | { result: 'success'; wroteReal: false }
  | { result: 'rejected'; code: 'listing_mapping_conflict' | 'listing_mapping_locked'; wroteReal: false };

export type SutochnoFinanceFact = {
  bookingId: string;
  source: 'ical_occupancy';
  payoutMinor: null;
  commissionMinor: null;
  commissionInOfficialContract: false;
};

export type SutochnoGuestContactCandidate = {
  bookingId: string;
  guestSafeName: null;
  guestContactRef: string;
  phone: null;
  email: null;
  autoMerge: false;
  identityFromIcal: false;
};

export type SutochnoRetryableError = {
  code: string;
  retryable: true;
  retryAfterMs?: number;
  status: number;
};

function asError(response: { status: number; code?: string; retryable: boolean; retryAfterMs?: number; body: unknown }): never {
  const code = response.code
    ?? (response.status === 429 ? SUTOCHNO_RATE_LIMIT_CODE
      : response.status === 503 ? SUTOCHNO_DISCONNECTED_CODE
        : response.status >= 500 ? SUTOCHNO_RETRYABLE_UPSTREAM_CODE
          : 'sutochno_transport_error');
  throw Object.assign(new Error(`Sutochno simulated transport ${response.status}`), {
    code,
    retryable: response.retryable,
    retryAfterMs: response.retryAfterMs,
    status: response.status,
    body: response.body,
  });
}

export class SutochnoOfflineLiveCoreAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider = 'other' as const;
  readonly candidateId = SUTOCHNO_OFFLINE_ADAPTER_ID;
  readonly connected = false as const;
  readonly supportsRealApi = false as const;
  readonly networkCalls = 0;
  readonly capabilities = SUTOCHNO_OFFLINE_CAPABILITIES;
  readonly transport: SimulatedSutochnoTransport;
  readonly asiAccountId: string;
  readonly sutochnoOwnerId: string;
  private mappings: Readonly<SutochnoListingMap>;

  get listingMap(): Readonly<SutochnoListingMap> {
    return this.mappings;
  }
  private readonly previousByObjectId = new Map<string, Map<string, NormalizedExternalBookingStatus>>();
  private lastCheckpoint: string | null = null;
  private readonly historyDirectory?: string;
  private snapshotHistory?: ReturnType<typeof createOfflineSnapshotHistory>;

  private get history() {
    return this.snapshotHistory ??= createOfflineSnapshotHistory(
      ['sutochno', this.asiAccountId, this.sutochnoOwnerId, this.mappings],
      this.historyDirectory,
    );
  }
  private incrementalBusy = false;

  constructor(input: {
    historyDirectory?: string;
    asiAccountId: string;
    sutochnoOwnerId: string;
    listingMap?: SutochnoListingMap;
    transport?: SimulatedSutochnoTransport;
    seed?: SimulatedSutochnoTransportOptions['seed'];
  }) {
    this.asiAccountId = input.asiAccountId;
    this.sutochnoOwnerId = input.sutochnoOwnerId;
    this.mappings = Object.freeze({ ...(input.listingMap ?? {}) });
    this.transport = input.transport ?? new SimulatedSutochnoTransport({
      asiAccountId: input.asiAccountId,
      sutochnoOwnerId: input.sutochnoOwnerId,
      seed: input.seed,
    });
    this.historyDirectory = input.historyDirectory;
  }

  getIdentity(): ChannelLiveAdapterIdentity {
    return {
      provider: 'other',
      label: 'Суточно.ру (офлайн iCal-контракт, не live)',
      supportsRealApi: false,
    };
  }

  get simulatedCallCount(): number {
    return this.transport.simulatedCallCount;
  }

  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
    if (raw === 'CONFIRMED' || raw === 'confirmed') return 'confirmed';
    if (raw === 'CANCELLED' || raw === 'canceled' || raw === 'cancelled') return 'cancelled';
    if (raw === 'TENTATIVE') return 'new';
    return normalizeExternalBookingStatus(raw);
  }

  classifyBookingChange(
    previousStatus: string | null | undefined,
    next: NormalizedExternalBookingStatus,
  ): ChannelLiveBookingChangeKind {
    return classifyBookingChange(previousStatus, next);
  }

  getProviderCursorPlaceholder(): ChannelLiveProviderCursor[] {
    return [{
      stream: 'incremental',
      checkpoint: this.lastCheckpoint,
      note: 'Local hash of GET /ical/export. Sutochno has no official incremental cursor. Refresh may take up to 2 hours.',
    }];
  }

  async listExternalProperties(): Promise<ChannelLiveExternalProperty[]> {
    if (this.transport.asiAccountId !== this.asiAccountId || this.transport.sutochnoOwnerId !== this.sutochnoOwnerId) {
      asError({ status: 403, code: SUTOCHNO_ACCOUNT_SCOPE_MISMATCH_CODE, retryable: false, body: null });
    }
    const snapshot = this.transport.snapshot();
    return snapshot.listings.map((item) => this.mapListing(item));
  }

  async fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    const items = await this.listExternalProperties();
    // Read every calendar successfully before updating cancellation history.
    const calendars = items.map(({ externalObjectId }) => ({
      objectId: externalObjectId,
      document: this.readOfficialOccupancy(externalObjectId),
    }));
    return calendars.flatMap(({ objectId, document }) => this.reconcileObjectBookings(objectId, document));
  }

  async fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    const items = await this.listExternalProperties();
    const days: ChannelLiveCalendarDay[] = [];
    for (const item of items) {
      const document = this.readOfficialOccupancy(item.externalObjectId);
      const occupancy = new Set<string>();
      for (const event of document.events) {
        if (event.status === 'CANCELLED') continue;
        for (const date of sutochnoExclusiveEndDays(event.dtstart, event.dtend)) occupancy.add(date);
      }
      for (const date of [...occupancy].sort()) {
        days.push({
          externalObjectId: item.externalObjectId,
          date,
          availabilityStatus: 'blocked',
        });
      }
    }
    return days;
  }

  async fetchPricingSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return [];
  }

  async loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    const history = this.history;
    const properties = await this.listExternalProperties();
    const bookings = properties.flatMap(({ externalObjectId }) =>
      this.reconcileObjectBookings(externalObjectId, this.readOfficialOccupancy(externalObjectId), new Map()));
    const calendar = await this.fetchCalendarSnapshot();
    const pricing = await this.fetchPricingSnapshot();
    const checkpoint = await history.initial({ bookings, calendar, pricing });
    return {
      properties,
      bookings,
      calendar,
      pricing,
      cursors: [{ stream: 'incremental', checkpoint }],
    };
  }

  async loadIncrementalBatch(input: {
    cursor: ChannelLiveProviderCursor | null;
    limit?: number;
  }): Promise<ChannelLiveIncrementalBatch> {
    if (this.incrementalBusy) throw new Error('offline_snapshot_busy');
    this.incrementalBusy = true;
    try {
      const page = await this.history.page(input, async previous => {
        const calendar = await this.fetchCalendarSnapshot();
        const pricing = await this.fetchPricingSnapshot();
        const items = await this.listExternalProperties();
        const bookings = items.flatMap(({ externalObjectId }) => {
          const previousRows = new Map(previous.filter(row => row.externalObjectId === externalObjectId)
            .map(row => [row.externalBookingId, row]));
          const history = new Map([...previousRows].map(([id, row]) => [id, row.status]));
          return this.reconcileObjectBookings(externalObjectId, this.readOfficialOccupancy(externalObjectId), history)
            .map(row => row.checkInDate ? row : { ...previousRows.get(row.externalBookingId), ...row });
        });
        return { bookings, calendar, pricing };
      });
      if (!page.hasMore) this.lastCheckpoint = page.nextCursor.checkpoint;
      return page;
    } finally { this.incrementalBusy = false; }
  }

  async readBookings(): Promise<ChannelLiveExternalBooking[]> {
    return this.fetchInitialBookingSnapshot();
  }

  async readCalendar(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchCalendarSnapshot();
  }

  async readRates(): Promise<ChannelLiveCalendarDay[]> {
    return this.fetchPricingSnapshot();
  }

  async writePrices(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('prices');
  }

  async writeAvailability(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('availability');
  }

  private mappingRejection(objectId: string, propertyId: string): SutochnoMappingResult | undefined {
    const existing = this.matchedPropertyId(objectId);
    if (existing === propertyId) return;
    if (existing !== null) return { result: 'rejected', code: 'listing_mapping_conflict', wroteReal: false };
    if (this.snapshotHistory) return { result: 'rejected', code: 'listing_mapping_locked', wroteReal: false };
  }

  mapListingToProperty(objectId: string, propertyId: string): SutochnoMappingResult {
    const rejection = this.mappingRejection(objectId, propertyId);
    if (rejection) return rejection;
    if (this.matchedPropertyId(objectId) !== propertyId) {
      this.mappings = Object.freeze({ ...this.mappings, [objectId]: propertyId });
    }
    return { result: 'success', wroteReal: false };
  }

  matchedPropertyId(objectId: string): string | null {
    return Object.hasOwn(this.mappings, objectId) ? this.mappings[objectId] : null;
  }

  unmatchedListings(items: ChannelLiveExternalProperty[]): ChannelLiveExternalProperty[] {
    return items.filter((item) => this.matchedPropertyId(item.externalObjectId) === null);
  }

  collectFinanceFacts(): SutochnoFinanceFact[] {
    return [];
  }

  rejectInventedFinance(): never {
    throw Object.assign(
      new Error('Публичный контракт Суточно.ру не содержит выплат, комиссии или предоплаты в iCal.'),
      { code: SUTOCHNO_FINANCE_NOT_IN_CONTRACT_CODE },
    );
  }

  collectGuestContactCandidates(bookings: ChannelLiveExternalBooking[]): SutochnoGuestContactCandidate[] {
    return bookings.map((booking) => ({
      bookingId: booking.externalBookingId,
      guestSafeName: null,
      guestContactRef: booking.guestContactRef ?? `sutochno-ical:${booking.externalBookingId}`,
      phone: null,
      email: null,
      autoMerge: false as const,
      identityFromIcal: false as const,
    }));
  }

  bindSyncKey(binding: SutochnoSyncKeyBinding): SutochnoMappingResult {
    const rejection = this.mappingRejection(binding.objectId, binding.propertyId);
    if (rejection) return rejection;
    this.call('OWNER_BINDING', '/owner/sync-key', undefined, binding);
    return this.mapListingToProperty(binding.objectId, binding.propertyId);
  }

  simulateImportFeedWrite(
    objectId: string,
    document: SutochnoIcalOccupancyDocument,
    safety?: SutochnoMassAvailabilitySafety | null,
  ): { result: 'success'; wroteReal: false } {
    assertMassAvailabilityConfirmed(document, safety);
    this.call('PUT', '/ical/import-feed', { objectId }, document, safety);
    return { result: 'success', wroteReal: false };
  }

  simulateOccupiedNightsWrite(
    objectId: string,
    ranges: Array<{ uid: string; dtstart: string; dtend: string }>,
    safety?: SutochnoMassAvailabilitySafety | null,
  ): { result: 'success'; wroteReal: false } {
    return this.simulateImportFeedWrite(objectId, {
      prodid: '-//ASI//Sutochno Occupancy Offline//RU',
      calscale: 'GREGORIAN',
      events: ranges.map((range) => ({ ...range, status: 'CONFIRMED' as const })),
    }, safety);
  }

  rejectUnconfirmedMassOpen(): never {
    assertMassAvailabilityConfirmed({ prodid: '-//ASI//empty', events: [] }, undefined);
    throw new Error('unreachable');
  }

  rejectSecondTariff(): never {
    return rejectSutochnoSecondTariff();
  }

  rejectUnofficialMethod(id: string): never {
    return rejectUnofficialSutochnoMethod(id);
  }

  readOfficialOccupancy(objectId: string): SutochnoIcalOccupancyDocument {
    const response = this.call('GET', '/ical/export', { objectId });
    const body = response.body as { document?: SutochnoIcalOccupancyDocument; ics?: string };
    if (body.document) return body.document;
    if (typeof body.ics === 'string') return parseSutochnoIcal(body.ics);
    return { prodid: '-//Sutochno//Occupancy//RU', events: [] };
  }

  readOfficialIcs(objectId: string): string {
    return serializeSutochnoIcal(this.readOfficialOccupancy(objectId));
  }

  private mapListing(item: SutochnoListing): ChannelLiveExternalProperty {
    return {
      externalObjectId: item.objectId,
      externalListingId: item.objectId,
      title: item.title ?? null,
      city: null,
      safeAddressSummary: null,
      status: item.publishedOnSutochno ? 'published' : 'unpublished',
      propertySetupId: this.matchedPropertyId(item.objectId),
    };
  }

  private reconcileObjectBookings(objectId: string, document: SutochnoIcalOccupancyDocument, history?: Map<string, NormalizedExternalBookingStatus>): ChannelLiveExternalBooking[] {
    const previousById = history ?? this.previousByObjectId.get(objectId) ?? new Map<string, NormalizedExternalBookingStatus>();
    const seen = new Set<string>();
    const bookings: ChannelLiveExternalBooking[] = document.events.map((event) => {
      const status = this.normalizeBookingStatus(event.status ?? 'CONFIRMED');
      const previous = previousById.get(event.uid) ?? null;
      const changeKind = this.classifyBookingChange(previous, status);
      seen.add(event.uid);
      previousById.set(event.uid, status);
      return {
        externalBookingId: event.uid,
        externalObjectId: objectId,
        guestSafeName: null,
        guestContactRef: `sutochno-ical:${event.uid}`,
        checkInDate: event.dtstart,
        checkOutDate: event.dtend,
        guestCount: null,
        status,
        changeKind,
      };
    });
    for (const [uid, previous] of previousById) {
      if (seen.has(uid)) continue;
      const changeKind = this.classifyBookingChange(previous, 'cancelled');
      previousById.set(uid, 'cancelled');
      bookings.push({
        externalBookingId: uid,
        externalObjectId: objectId,
        guestSafeName: null,
        guestContactRef: `sutochno-ical:${uid}`,
        status: 'cancelled',
        changeKind,
      });
    }
    if (!history) this.previousByObjectId.set(objectId, previousById);
    return bookings;
  }


  private call(
    method: 'GET' | 'PUT' | 'OWNER_BINDING',
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
    body?: unknown,
    safety?: SutochnoMassAvailabilitySafety | null,
  ) {
    const response = this.transport.request({
      method,
      path,
      query,
      body,
      safety,
      asiAccountId: this.asiAccountId,
      sutochnoOwnerId: this.sutochnoOwnerId,
    });
    if (response.status >= 400) asError(response);
    return response;
  }
}

export function createSutochnoOfflineLiveCoreAdapter(
  input?: Partial<ConstructorParameters<typeof SutochnoOfflineLiveCoreAdapter>[0]>,
): SutochnoOfflineLiveCoreAdapter {
  return new SutochnoOfflineLiveCoreAdapter({
    asiAccountId: input?.asiAccountId ?? 'acct-sutochno-offline',
    sutochnoOwnerId: input?.sutochnoOwnerId ?? 'owner-sutochno-1',
    listingMap: input?.listingMap,
    transport: input?.transport,
    seed: input?.seed,
    historyDirectory: input?.historyDirectory,
  });
}

export function isSutochnoRetryableError(error: unknown): error is SutochnoRetryableError {
  if (!error || typeof error !== 'object') return false;
  const rec = error as { retryable?: unknown; code?: unknown; status?: unknown };
  return rec.retryable === true && typeof rec.code === 'string';
}

export { CHANNEL_MANAGER_WRITES_DISABLED_CODE } from './channel-manager-live-core';
export { SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE };
