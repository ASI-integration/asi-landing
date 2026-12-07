/**
 * Avito offline Live Core adapter. Uses the official STR/items contract through
 * SimulatedAvitoTransport. Real HTTP, credentials and outbound live writes stay off.
 */
import {
  AVITO_DISCONNECTED_CODE,
  AVITO_OCCUPANCY_OVERLAP_CODE,
  AVITO_RATE_LIMIT_CODE,
  AVITO_RETRYABLE_UPSTREAM_CODE,
  assertOfficialAvitoBookingStatus,
  assertYearAheadCloseConfirmed,
  avitoExclusiveEndDays,
  avitoInclusiveEndDays,
  avitoYearAheadEnd,
  occupancyNightToOpenEnd,
  rejectUnofficialAvitoMethod,
  rublesToMinor,
  type AvitoOfficialBaseParams,
  type AvitoOfficialBooking,
  type AvitoOfficialIntervalsBody,
  type AvitoOfficialItem,
  type AvitoOfficialOccupancyBody,
  type AvitoOfficialPricesBody,
  type AvitoYearAheadCloseSafety,
} from './channel-manager-avito-contract';
import {
  occupancyBlockedDates,
  intervalOpenDates,
  SimulatedAvitoTransport,
  type SimulatedAvitoTransportOptions,
} from './channel-manager-avito-simulated-transport';
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  classifyBookingChange,
  createOfflineSnapshotPage,
  offlineSnapshotPageCheckpoint,
  readOfflineSnapshotPage,
  type OfflineSnapshotPage,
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

export const AVITO_OFFLINE_ADAPTER_ID = 'avito' as const;

export const AVITO_OFFLINE_CAPABILITIES: ChannelLiveCapabilities = {
  listExternalProperties: true,
  initialBookingSnapshot: true,
  calendarSnapshot: true,
  incrementalCursor: true,
  webhooks: false,
  writePrices: false,
  writeAvailability: false,
};

export type AvitoListingMap = Record<string, string>;

export type AvitoFinanceFact = {
  bookingId: string;
  source: 'str_booking';
  grossMinor?: number;
  depositOwnerMinor?: number;
  avitoCommissionMinor?: number;
  depositTotalMinor?: number;
  commissionMinor?: number;
  commissionSource: 'safe_deposit.tax';
  commissionScope: 'prepayment_safe_deposit';
  payoutMinor: null;
  commissionInOfficialContract: true;
};

export type AvitoGuestContactCandidate = {
  bookingId: string;
  guestSafeName: string | null;
  guestContactRef: string;
  phone: string | null;
  email: string | null;
  autoMerge: false;
};

export type AvitoRetryableError = {
  code: string;
  retryable: true;
  retryAfterMs?: number;
  status: number;
};

export type AvitoAdapterSyncWindow = {
  dateStart: string;
  dateEnd: string;
  withUnpaid?: boolean;
};

const DEFAULT_WINDOW: AvitoAdapterSyncWindow = {
  dateStart: '2026-12-01',
  dateEnd: '2027-03-01',
  withUnpaid: true,
};

function asError(response: { status: number; code?: string; retryable: boolean; retryAfterMs?: number; body: unknown }): never {
  const code = response.code
    ?? (response.status === 409 ? AVITO_OCCUPANCY_OVERLAP_CODE
      : response.status === 429 ? AVITO_RATE_LIMIT_CODE
        : response.status === 503 ? AVITO_DISCONNECTED_CODE
          : response.status >= 500 ? AVITO_RETRYABLE_UPSTREAM_CODE
            : 'avito_transport_error');
  throw Object.assign(new Error(`Avito simulated transport ${response.status}`), {
    code,
    retryable: response.retryable,
    retryAfterMs: response.retryAfterMs,
    status: response.status,
    body: response.body,
  });
}

function eachDateInclusive(from: string, to: string): string[] {
  return avitoInclusiveEndDays(from, to);
}

export class AvitoOfflineLiveCoreAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider = 'other' as const;
  readonly candidateId = AVITO_OFFLINE_ADAPTER_ID;
  readonly connected = false as const;
  readonly supportsRealApi = false as const;
  readonly networkCalls = 0;
  readonly capabilities = AVITO_OFFLINE_CAPABILITIES;
  readonly transport: SimulatedAvitoTransport;
  readonly asiAccountId: string;
  readonly avitoUserId: number;
  readonly listingMap: AvitoListingMap;
  readonly window: AvitoAdapterSyncWindow;
  private previousById = new Map<string, NormalizedExternalBookingStatus>();
  private lastCheckpoint: string | null = null;
  private pendingSnapshot: OfflineSnapshotPage | null = null;
  private incrementalBusy = false;

  constructor(input: {
    asiAccountId: string;
    avitoUserId: number;
    listingMap?: AvitoListingMap;
    window?: Partial<AvitoAdapterSyncWindow>;
    transport?: SimulatedAvitoTransport;
    seed?: SimulatedAvitoTransportOptions['seed'];
  }) {
    this.asiAccountId = input.asiAccountId;
    this.avitoUserId = input.avitoUserId;
    this.listingMap = { ...(input.listingMap ?? {}) };
    this.window = { ...DEFAULT_WINDOW, ...input.window };
    this.transport = input.transport ?? new SimulatedAvitoTransport({
      asiAccountId: input.asiAccountId,
      avitoUserId: input.avitoUserId,
      seed: input.seed,
      nowDate: this.window.dateStart,
    });
  }

  getIdentity(): ChannelLiveAdapterIdentity {
    return {
      provider: 'other',
      label: 'Авито (офлайн-контракт, не live)',
      supportsRealApi: false,
    };
  }

  get simulatedCallCount(): number {
    return this.transport.simulatedCallCount;
  }

  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
    if (typeof raw === 'string') {
      const official = assertOfficialAvitoBookingStatus(raw);
      if (official === 'unknown' || official === 'overbook') return 'unknown';
      if (official === 'canceled') return 'cancelled';
      return normalizeExternalBookingStatus(official);
    }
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
      note: 'Local hash of GET /realty/.../bookings. Avito has no official incremental cursor.',
    }];
  }

  async listExternalProperties(): Promise<ChannelLiveExternalProperty[]> {
    const response = this.call('GET', '/core/v1/items', { page: 1, per_page: 50 });
    const resources = Array.isArray((response.body as { resources?: unknown[] }).resources)
      ? (response.body as { resources: AvitoOfficialItem[] }).resources
      : [];
    return resources.map((item) => this.mapItem(item));
  }

  async fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    const items = await this.listExternalProperties();
    const bookings: ChannelLiveExternalBooking[] = [];
    for (const item of items) {
      bookings.push(...this.readItemBookings(item.externalObjectId));
    }
    return bookings;
  }

  async fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    const items = await this.listExternalProperties();
    const snapshot = this.transport.snapshot();
    const days: ChannelLiveCalendarDay[] = [];
    for (const item of items) {
      const bookings = this.readItemBookings(item.externalObjectId, false);
      const occupancy = new Set<string>(occupancyBlockedDates(snapshot.occupancyByItemId[item.externalObjectId]));
      for (const booking of bookings) {
        if (booking.status === 'cancelled' || booking.status === 'unknown') continue;
        if (booking.checkInDate && booking.checkOutDate) {
          for (const date of avitoExclusiveEndDays(booking.checkInDate, booking.checkOutDate)) occupancy.add(date);
        }
      }
      const intervalState = snapshot.intervalsByItemId[item.externalObjectId];
      const open = new Set<string>(intervalOpenDates(intervalState));
      const windowDates = eachDateInclusive(this.window.dateStart, this.window.dateEnd);
      const yearAheadFrom = intervalState?.yearAheadFrom ?? this.window.dateStart;
      const yearAheadUntil = intervalState?.yearAheadUntil ?? avitoYearAheadEnd(yearAheadFrom);
      const yearAheadDates = avitoExclusiveEndDays(yearAheadFrom, yearAheadUntil);
      const dates = intervalState?.yearAheadClose
        ? yearAheadDates
        : [...new Set([...occupancy, ...open, ...windowDates.filter((date) => occupancy.has(date))])].sort();
      for (const date of dates) {
        const blocked = occupancy.has(date) || (intervalState?.yearAheadClose === true && !open.has(date));
        days.push({
          externalObjectId: item.externalObjectId,
          date,
          availabilityStatus: blocked ? 'blocked' : 'open',
        });
      }
    }
    return days;
  }

  async fetchPricingSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    const snapshot = this.transport.snapshot();
    const days: ChannelLiveCalendarDay[] = [];
    for (const [itemId, periods] of Object.entries(snapshot.pricesByItemId)) {
      const minStay = snapshot.baseByItemId[itemId]?.minimal_duration ?? null;
      for (const period of periods) {
        for (const date of avitoInclusiveEndDays(period.date_from, period.date_to)) {
          days.push({
            externalObjectId: itemId,
            date,
            priceAmount: period.night_price ?? null,
            currency: 'RUB',
            minStay: period.minimal_duration ?? minStay ?? null,
          });
        }
      }
    }
    return days;
  }

  async loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    const properties = await this.listExternalProperties();
    const bookings = await this.fetchInitialBookingSnapshot();
    const calendar = await this.fetchCalendarSnapshot();
    const pricing = await this.fetchPricingSnapshot();
    this.pendingSnapshot = null;
    this.lastCheckpoint = offlineSnapshotPageCheckpoint(createOfflineSnapshotPage({startCheckpoint:null,bookings,calendar,pricing}));
    return {
      properties,
      bookings,
      calendar,
      pricing,
      cursors: this.getProviderCursorPlaceholder(),
    };
  }

  async loadIncrementalBatch(input: {
    cursor: ChannelLiveProviderCursor | null;
    limit?: number;
  }): Promise<ChannelLiveIncrementalBatch> {
    if (this.incrementalBusy) throw new Error('offline_snapshot_busy');
    this.incrementalBusy = true;
    try {
    const current=input.cursor?.checkpoint??null;
    if(input.limit!==undefined&&(!Number.isSafeInteger(input.limit)||input.limit<=0))throw new Error('offline_snapshot_invalid_limit');
    if(this.pendingSnapshot&&current===offlineSnapshotPageCheckpoint(this.pendingSnapshot)){
      // Only the caller's final checkpoint acknowledges delivery of every page.
      this.pendingSnapshot=null;
    }
    if(!this.pendingSnapshot){
      if(current?.includes(':offset:'))throw new Error('offline_snapshot_continuation_unavailable');
      // Observe other streams before mutating local booking history.
      const calendar=await this.fetchCalendarSnapshot();
      const pricing=await this.fetchPricingSnapshot();
      const bookings=await this.fetchInitialBookingSnapshot();
      const snapshot=createOfflineSnapshotPage({startCheckpoint:current,bookings,calendar,pricing});
      const next=offlineSnapshotPageCheckpoint(snapshot);
      if(current===next)return {bookings:[],calendar:[],pricing:[],currentCursor:input.cursor,nextCursor:{stream:'incremental',checkpoint:next},hasMore:false};
      this.pendingSnapshot=snapshot;
    }
    const page=readOfflineSnapshotPage(this.pendingSnapshot,input.cursor,input.limit);
    if(!page.hasMore)this.lastCheckpoint=page.nextCursor.checkpoint;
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

  mapListing(itemId: number | string, propertyId: string): void {
    this.listingMap[String(itemId)] = propertyId;
  }

  matchedPropertyId(itemId: string): string | null {
    return this.listingMap[itemId] ?? null;
  }

  unmatchedListings(items: ChannelLiveExternalProperty[]): ChannelLiveExternalProperty[] {
    return items.filter((item) => !this.listingMap[item.externalObjectId]);
  }

  collectFinanceFacts(bookings: AvitoOfficialBooking[]): AvitoFinanceFact[] {
    return bookings.map((booking) => {
      const avitoCommissionMinor = rublesToMinor(booking.safe_deposit?.tax ?? null);
      return {
        bookingId: String(booking.avito_booking_id),
        source: 'str_booking' as const,
        grossMinor: rublesToMinor(booking.base_price ?? null),
        depositOwnerMinor: rublesToMinor(booking.safe_deposit?.owner_amount ?? null),
        avitoCommissionMinor,
        depositTotalMinor: rublesToMinor(booking.safe_deposit?.total_amount ?? null),
        commissionMinor: avitoCommissionMinor,
        commissionSource: 'safe_deposit.tax' as const,
        commissionScope: 'prepayment_safe_deposit' as const,
        payoutMinor: null,
        commissionInOfficialContract: true as const,
      };
    });
  }

  collectGuestContactCandidates(bookings: AvitoOfficialBooking[]): AvitoGuestContactCandidate[] {
    return bookings.map((booking) => ({
      bookingId: String(booking.avito_booking_id),
      guestSafeName: booking.contact?.name ?? null,
      guestContactRef: `avito:${booking.avito_booking_id}`,
      phone: booking.contact?.phone ?? null,
      email: booking.contact?.email ?? null,
      autoMerge: false as const,
    }));
  }

  simulateAvailabilityWrite(
    itemId: number,
    body: AvitoOfficialOccupancyBody,
  ): { result: 'success'; wroteReal: false } {
    this.call('POST', `/core/v1/accounts/${this.avitoUserId}/items/${itemId}/bookings`, undefined, body);
    return { result: 'success', wroteReal: false };
  }

  simulateOccupiedNightsWrite(
    itemId: number,
    dates: string[],
    extra?: Pick<AvitoOfficialOccupancyBody, 'source'>,
  ): { result: 'success'; wroteReal: false } {
    return this.simulateAvailabilityWrite(itemId, {
      bookings: dates.map((date) => occupancyNightToOpenEnd(date)),
      source: extra?.source ?? 'asi',
    });
  }

  simulatePriceWrite(
    itemId: number,
    body: AvitoOfficialPricesBody,
  ): { result: 'success'; wroteReal: false } {
    this.call('POST', `/realty/v1/accounts/${this.avitoUserId}/items/${itemId}/prices`, undefined, body);
    return { result: 'success', wroteReal: false };
  }

  simulateIntervalWrite(
    itemId: number,
    body: Omit<AvitoOfficialIntervalsBody, 'item_id'> & { item_id?: number },
    safety?: AvitoYearAheadCloseSafety | null,
  ): { result: 'success'; wroteReal: false; yearAheadClose: true } {
    assertYearAheadCloseConfirmed(safety);
    this.call('POST', '/realty/v1/items/intervals', undefined, {
      item_id: body.item_id ?? itemId,
      intervals: body.intervals,
      source: body.source ?? 'asi',
    });
    return { result: 'success', wroteReal: false, yearAheadClose: true };
  }

  rejectUnconfirmedYearAheadClose(): never {
    assertYearAheadCloseConfirmed(undefined);
    throw new Error('unreachable');
  }

  simulateBaseParamsWrite(
    itemId: number,
    body: AvitoOfficialBaseParams,
  ): { result: 'success'; wroteReal: false } {
    this.call('POST', `/realty/v1/items/${itemId}/base`, undefined, body);
    return { result: 'success', wroteReal: false };
  }

  rejectUnofficialMethod(id: string): never {
    return rejectUnofficialAvitoMethod(id);
  }

  readOfficialBookings(itemId: number, withUnpaid = true): AvitoOfficialBooking[] {
    const response = this.call(
      'GET',
      `/realty/v1/accounts/${this.avitoUserId}/items/${itemId}/bookings`,
      {
        date_start: this.window.dateStart,
        date_end: this.window.dateEnd,
        with_unpaid: withUnpaid,
      },
    );
    const bookings = (response.body as { bookings?: AvitoOfficialBooking[] }).bookings;
    return Array.isArray(bookings) ? bookings : [];
  }

  private mapItem(item: AvitoOfficialItem): ChannelLiveExternalProperty {
    return {
      externalObjectId: String(item.id),
      externalListingId: String(item.id),
      title: item.title ?? null,
      city: null,
      safeAddressSummary: item.address ?? null,
      status: item.status ?? undefined,
      propertySetupId: this.listingMap[String(item.id)] ?? null,
    };
  }

  private readItemBookings(itemId: string, remember = true): ChannelLiveExternalBooking[] {
    const rows = this.readOfficialBookings(Number(itemId), this.window.withUnpaid !== false);
    return rows.map((booking) => {
      const status = this.normalizeBookingStatus(booking.status);
      const previous = this.previousById.get(String(booking.avito_booking_id)) ?? null;
      const changeKind = this.classifyBookingChange(previous, status);
      if (remember) this.previousById.set(String(booking.avito_booking_id), status);
      return {
        externalBookingId: String(booking.avito_booking_id),
        externalObjectId: itemId,
        guestSafeName: booking.contact?.name ?? null,
        guestContactRef: `avito:${booking.avito_booking_id}`,
        checkInDate: booking.check_in,
        checkOutDate: booking.check_out,
        guestCount: booking.guest_count ?? null,
        status,
        changeKind,
      };
    });
  }


  private call(
    method: 'GET' | 'POST',
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
    body?: unknown,
  ) {
    const response = this.transport.request({
      method,
      path,
      query,
      body,
      asiAccountId: this.asiAccountId,
      avitoUserId: this.avitoUserId,
    });
    if (response.status >= 400) asError(response);
    return response;
  }
}

export function createAvitoOfflineLiveCoreAdapter(input?: Partial<ConstructorParameters<typeof AvitoOfflineLiveCoreAdapter>[0]>): AvitoOfflineLiveCoreAdapter {
  return new AvitoOfflineLiveCoreAdapter({
    asiAccountId: input?.asiAccountId ?? 'acct-avito-offline',
    avitoUserId: input?.avitoUserId ?? 1001,
    listingMap: input?.listingMap,
    window: input?.window,
    transport: input?.transport,
    seed: input?.seed,
  });
}

export function isAvitoRetryableError(error: unknown): error is AvitoRetryableError {
  if (!error || typeof error !== 'object') return false;
  const rec = error as { retryable?: unknown; code?: unknown; status?: unknown };
  return rec.retryable === true && typeof rec.code === 'string';
}

export { CHANNEL_MANAGER_WRITES_DISABLED_CODE };
