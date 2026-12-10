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
  type SimulatedAvitoAccountState,
} from './channel-manager-avito-simulated-transport';
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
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

import {createPostgresAvitoAccountReadQuota,type AvitoAccountReadQuota} from './channel-manager-avito-quota';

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
  private readonly history: ReturnType<typeof createOfflineSnapshotHistory>;
  private incrementalBusy = false;
  private initialInFlight:Promise<ChannelLiveInitialSnapshot>|null=null;
  private readInFlight:Promise<Omit<ChannelLiveInitialSnapshot,'cursors'>>|null=null;
  private readonly readQuota?:AvitoAccountReadQuota;

  constructor(input: {
    historyDirectory?: string;
    asiAccountId: string;
    avitoUserId: number;
    listingMap?: AvitoListingMap;
    window?: Partial<AvitoAdapterSyncWindow>;
    transport?: SimulatedAvitoTransport;
    seed?: SimulatedAvitoTransportOptions['seed'];
    readQuota?:AvitoAccountReadQuota;
  }) {
    this.asiAccountId = input.asiAccountId;
    this.readQuota=input.readQuota;
    this.avitoUserId = input.avitoUserId;
    this.listingMap = Object.freeze({ ...(input.listingMap ?? {}) });
    this.window = Object.freeze({ ...DEFAULT_WINDOW, ...input.window });
    this.transport = input.transport ?? new SimulatedAvitoTransport({
      asiAccountId: input.asiAccountId,
      avitoUserId: input.avitoUserId,
      seed: input.seed,
      nowDate: this.window.dateStart,
    });
    this.history = createOfflineSnapshotHistory(['avito', this.asiAccountId, this.avitoUserId, this.window, this.listingMap], input.historyDirectory);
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
    return this.discoverProperties(false);
  }
  private async discoverProperties(wait:boolean):Promise<ChannelLiveExternalProperty[]>{
    const items=new Map<string,ChannelLiveExternalProperty>();
    const revision=this.transport.snapshotRevision;
    for(let page=1;page<=201;page++){
      const response=await this.readCall('/core/v1/items',{page,per_page:50},wait||page>1,revision);
      const resources=(response.body as {resources?:AvitoOfficialItem[]}).resources;
      if(!Array.isArray(resources)||resources.length>50)throw Error('avito_listing_page_invalid');
      if(page===201&&resources.length)throw Error('avito_listing_page_limit');
      for(const item of resources){if(!item||!Number.isSafeInteger(item.id)||item.id<=0)throw Error('avito_listing_id_invalid');items.set(String(item.id),this.mapItem(item));}
      if(resources.length<50)return [...items.values()];
    }
    throw Error('avito_listing_page_limit');
  }

  async fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    return (await this.readSnapshot()).bookings;
  }

  async fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return (await this.captureRead()).calendar;
  }

  /** A shared capture for initial, incremental, standalone booking/calendar/rate
   * reads and ingest. The adapter is immutable and tenant-bound. */
  private async captureRead():Promise<Omit<ChannelLiveInitialSnapshot,'cursors'>>{
    if(this.readInFlight)return structuredClone(await this.readInFlight);
    const run=this.captureReadOnce();this.readInFlight=run;
    try{return structuredClone(await run);}finally{if(this.readInFlight===run)this.readInFlight=null;}
  }

  async readSnapshot():Promise<Omit<ChannelLiveInitialSnapshot,'cursors'>>{
    const result=await this.captureRead();
    const previous=new Map(this.previousById);
    result.bookings=result.bookings.map(row=>{
      const key=JSON.stringify([row.externalObjectId,row.externalBookingId]);
      const changeKind=this.classifyBookingChange(previous.get(key),row.status);
      this.previousById.set(key,row.status);return {...row,changeKind};
    });return result;
  }

  private async readCall(path:string,query:Record<string,string|number|boolean|undefined>,wait:boolean,revision:number){
    const assertRevision=()=>{if(this.transport.snapshotRevision!==revision)throw Object.assign(Error('avito_snapshot_changed_during_capture'),{code:'avito_snapshot_changed_during_capture',retryable:true});};
    const owner=this.transport.snapshot();
    if(owner.asiAccountId!==this.asiAccountId||owner.avitoUserId!==this.avitoUserId)asError({status:403,code:'account_scope_mismatch',retryable:false,body:null});
    // In server-managed mode every read spends one durable account slot before
    // dispatch. No fallback on a failed or ambiguous database response.
    if(this.readQuota){
      for(let attempt=0;attempt<120;attempt++){
        assertRevision();const slot=await this.readQuota.take(this.asiAccountId);assertRevision();
        if(slot.allowed)return this.dispatch('GET',path,query);
        if(!wait||slot.retryAfterMs>1000)asError({status:429,code:AVITO_RATE_LIMIT_CODE,retryable:true,retryAfterMs:slot.retryAfterMs,body:null});
        await new Promise<void>(resolve=>setTimeout(resolve,slot.retryAfterMs));
      }
      throw Error('avito_quota_wait_limit');
    }
    // Pure simulator: recheck and spend synchronously in the same event-loop
    // turn, avoiding the old await/check/use race on a shared transport.
    for(;;){
      assertRevision();const delay=this.transport.readSlotWaitMs();
      if(delay<=0||!wait)return this.dispatch('GET',path,query);
      await new Promise<void>(resolve=>setTimeout(resolve,delay));
    }
  }

  private async captureReadOnce():Promise<Omit<ChannelLiveInitialSnapshot,'cursors'>>{
    const revision=this.transport.snapshotRevision;
    const snapshot=this.transport.snapshot();
    if(snapshot.asiAccountId!==this.asiAccountId||snapshot.avitoUserId!==this.avitoUserId)asError({status:403,code:'account_scope_mismatch',retryable:false,body:null});
    const assertRevision=()=>{if(this.transport.snapshotRevision!==revision)throw Object.assign(Error('avito_snapshot_changed_during_capture'),{code:'avito_snapshot_changed_during_capture',retryable:true});};
    const properties=await this.discoverProperties(true);
    const byItem=new Map<string,ChannelLiveExternalBooking[]>();
    for(const item of properties){
      if(byItem.has(item.externalObjectId))continue;
      const response=await this.readCall(`/realty/v1/accounts/${this.avitoUserId}/items/${item.externalObjectId}/bookings`,{date_start:this.window.dateStart,date_end:this.window.dateEnd,with_unpaid:this.window.withUnpaid!==false},true,revision);
      const rows=(response.body as {bookings?:AvitoOfficialBooking[]}).bookings;
      if(!Array.isArray(rows))throw Error('avito_bookings_payload_invalid');
      byItem.set(item.externalObjectId,this.mapBookingRows(item.externalObjectId,rows,false));
    }
    assertRevision();
    const known=new Set(properties.map(p=>p.externalObjectId));
    return {properties,bookings:[...byItem.values()].flat(),calendar:this.calendarFromCapture(properties,byItem,snapshot),pricing:this.pricingFromCapture(snapshot).filter(row=>known.has(row.externalObjectId))};
  }

  private calendarFromCapture(items: ChannelLiveExternalProperty[], byItem: Map<string, ChannelLiveExternalBooking[]>,snapshot:SimulatedAvitoAccountState): ChannelLiveCalendarDay[] {
    const days: ChannelLiveCalendarDay[] = [];
    for (const item of items) {
      const bookings = byItem.get(item.externalObjectId) ?? [];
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
        ? [...new Set([...yearAheadDates, ...occupancy, ...open])].sort()
        : [...new Set([...occupancy, ...open, ...windowDates.filter((date) => occupancy.has(date))])].sort();
      for (const date of dates) {
        const blocked = occupancy.has(date) || (intervalState?.yearAheadClose === true && date >= yearAheadFrom && date < yearAheadUntil && !open.has(date));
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
    return (await this.captureRead()).pricing;
  }

  private pricingFromCapture(snapshot:SimulatedAvitoAccountState):ChannelLiveCalendarDay[]{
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

  async loadInitialSnapshot():Promise<ChannelLiveInitialSnapshot>{
    if(this.initialInFlight)return structuredClone(await this.initialInFlight);
    const run=this.captureInitialSnapshot();this.initialInFlight=run;
    try{return structuredClone(await run);}finally{if(this.initialInFlight===run)this.initialInFlight=null;}
  }

  private async captureInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    const {properties,bookings,calendar,pricing}=await this.captureRead();
    const checkpoint = await this.history.initial({ bookings, calendar, pricing });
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
        const capture=await this.captureRead();
        const {calendar,pricing}=capture;
        const previousByKey = new Map(previous.map(row => [JSON.stringify([row.externalObjectId, row.externalBookingId]), row.status]));
        const bookings = capture.bookings.map(row => ({
          ...row,
          changeKind: this.classifyBookingChange(previousByKey.get(JSON.stringify([row.externalObjectId, row.externalBookingId])), row.status),
        }));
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

  mapListing(itemId: number | string, propertyId: string): void {
    // History is keyed to the immutable mapping. Reconstruct the adapter for a new mapping.
    if(this.listingMap[String(itemId)]!==propertyId)throw Object.assign(new Error('listing_mapping_immutable'),{code:'listing_mapping_immutable'});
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
    return this.mapBookingRows(itemId,this.readOfficialBookings(Number(itemId),this.window.withUnpaid!==false),remember);
  }

  private mapBookingRows(itemId:string,rows:AvitoOfficialBooking[],remember:boolean):ChannelLiveExternalBooking[]{
    return rows.map((booking)=>{
      const status = this.normalizeBookingStatus(booking.status);
      const key=JSON.stringify([itemId,String(booking.avito_booking_id)]);
      const previous = this.previousById.get(key) ?? null;
      const changeKind = this.classifyBookingChange(previous, status);
      if (remember) this.previousById.set(key, status);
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
    if(this.readQuota)throw Error('avito_durable_quota_requires_async_read');
    return this.dispatch(method,path,query,body);
  }

  private dispatch(method:'GET'|'POST',path:string,query?:Record<string,string|number|boolean|undefined>,body?:unknown){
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
    historyDirectory: input?.historyDirectory,
    readQuota:input?.readQuota,
  });
}

/** Explicit server-managed mode. Does not enable real provider calls. */
export function createServerManagedAvitoOfflineAdapter(input:Omit<ConstructorParameters<typeof AvitoOfflineLiveCoreAdapter>[0],'readQuota'>){
 return new AvitoOfflineLiveCoreAdapter({...input,readQuota:createPostgresAvitoAccountReadQuota()});
}

export function isAvitoRetryableError(error: unknown): error is AvitoRetryableError {
  if (!error || typeof error !== 'object') return false;
  const rec = error as { retryable?: unknown; code?: unknown; status?: unknown };
  return rec.retryable === true && typeof rec.code === 'string';
}

export { CHANNEL_MANAGER_WRITES_DISABLED_CODE };
