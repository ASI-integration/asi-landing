import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('avito adapter must not call supabase');
    },
    rpc: () => {
      throw new Error('avito adapter must not call supabase rpc');
    },
  },
}));

import {
  AVITO_METHODS_NOT_IN_OFFICIAL_CONTRACT,
  AVITO_METHOD_NOT_IN_CONTRACT_CODE,
  AVITO_OFFICIAL_METHODS,
  AVITO_OFFICIAL_SCOPES,
  ASI_AVITO_PARTNER_ACCESS_REQUIREMENTS,
} from '../channel-manager-avito-contract';
import { AvitoOfflineLiveCoreAdapter, isAvitoRetryableError } from '../channel-manager-avito-adapter';
import { ingestAvitoSnapshotIntoCircuit } from '../channel-manager-avito-ingest';
import { SimulatedAvitoTransport } from '../channel-manager-avito-simulated-transport';
import { AsiChannelLifecycleIntegration, REAL_SENDS_ENABLED } from '../channel-manager-lifecycle-integration';
import { AsiLiveCoreOfflineCircuit } from '../channel-manager-offline-circuit';
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  createOtaQuotaAdapter,
  listUnifiedLiveCoreAdapterCatalog,
  prepareFirstOfficialOtaAdapterDevelopment,
} from '../channel-manager-ota-adapters';
import { REAL_OTA_PUBLISHING_ENABLED } from '../channel-publishing-preparation';

const ACCOUNT = 'acct-avito-1';
const OTHER = 'acct-avito-2';
const PROPERTY = 'prop-avito-1';
const USER = 44001;
const ITEM = 88001;

function seedBooking(status: string, extra: Record<string, unknown> = {}) {
  return {
    avito_booking_id: 11111,
    base_price: 8000,
    check_in: '2026-12-10',
    check_out: '2026-12-12',
    contact: { email: 'guest@example.test', name: 'Иван', phone: '9997770000' },
    guest_count: 1,
    nights: 2,
    safe_deposit: { owner_amount: 4500, tax: 500, total_amount: 5000 },
    status,
    ...extra,
  };
}

function adapter(historyDirectory?: string) {
  return new AvitoOfflineLiveCoreAdapter({
    asiAccountId: ACCOUNT,
    historyDirectory,
    avitoUserId: USER,
    listingMap: { [String(ITEM)]: PROPERTY },
    seed: {
      items: [{
        id: ITEM,
        title: 'Квартира у вокзала',
        address: 'Иркутск, Ленина 1',
        status: 'active',
        url: 'https://www.avito.ru/item/88001',
      }],
      bookingsByItemId: { [String(ITEM)]: [seedBooking('active')] },
      balancePenny: 120000,
    },
  });
}

describe('Avito official offline Live Core adapter', () => {
  it('records only confirmed official methods and refuses invented ones', () => {
    const ids = AVITO_OFFICIAL_METHODS.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([
      'get_realty_bookings',
      'put_bookings_info',
      'post_realty_prices',
      'post_realty_intervals',
      'post_realty_base',
      'get_items',
    ]));
    expect(ids).not.toEqual(expect.arrayContaining([...AVITO_METHODS_NOT_IN_OFFICIAL_CONTRACT]));
    expect(AVITO_OFFICIAL_SCOPES).toContain('short_term_rent:read');
    const avito = adapter();
    expect(() => avito.rejectUnofficialMethod('str_booking_webhook')).toThrowError(/официальном контракте/);
    expect(avito.transport.request({
      method: 'GET',
      path: '/realty/v1/invented-cursor',
      asiAccountId: ACCOUNT,
      avitoUserId: USER,
    }).code).toBe(AVITO_METHOD_NOT_IN_CONTRACT_CODE);
  });

  it('imports listings and matches them to the owner property without a live connection', async () => {
    const avito = adapter();
    const listings = await avito.listExternalProperties();
    expect(listings).toEqual([expect.objectContaining({
      externalObjectId: String(ITEM),
      propertySetupId: PROPERTY,
      title: 'Квартира у вокзала',
    })]);
    expect(avito.unmatchedListings(listings)).toEqual([]);
    expect(avito.connected).toBe(false);
    expect(avito.supportsRealApi).toBe(false);
    expect(avito.networkCalls).toBe(0);
  });

  it('reads new, changed and canceled bookings from official GET bookings', async () => {
    const avito = adapter();
    const created = await avito.readBookings();
    expect(created[0]).toEqual(expect.objectContaining({
      externalBookingId: '11111',
      status: 'confirmed',
      changeKind: 'created',
      guestContactRef: 'avito:11111',
    }));

    avito.transport.seedBooking(ITEM, seedBooking('active', { check_out: '2026-12-13' }));
    const updated = await avito.readBookings();
    expect(updated[0]?.changeKind).toBe('updated');
    expect(updated[0]?.checkOutDate).toBe('2026-12-13');

    avito.transport.seedBooking(ITEM, seedBooking('canceled', { check_out: '2026-12-13' }));
    const canceled = await avito.readBookings();
    expect(canceled[0]?.status).toBe('cancelled');
    expect(canceled[0]?.changeKind).toBe('cancelled');
  });

  it('includes pending bookings only when with_unpaid is set, and leaves unknown statuses unknown', async () => {
    const avito = adapter();
    avito.transport.seedBooking(ITEM, seedBooking('pending', { avito_booking_id: 22222 }));
    avito.transport.seedBooking(ITEM, seedBooking('mystery', { avito_booking_id: 33333 }));
    const withUnpaid = avito.readOfficialBookings(ITEM, true);
    const paidOnly = avito.readOfficialBookings(ITEM, false);
    expect(withUnpaid.map((row) => row.avito_booking_id).sort()).toEqual([11111, 22222, 33333]);
    expect(paidOnly.map((row) => row.avito_booking_id)).toEqual([11111, 33333]);
    expect(avito.normalizeBookingStatus('pending')).toBe('new');
    expect(avito.normalizeBookingStatus('mystery')).toBe('unknown');
  });

  it('syncs occupancy and rates through simulated official write methods only', async () => {
    const avito = adapter();
    expect(avito.simulateOccupiedNightsWrite(ITEM, ['2026-12-20'], { source: 'asi' }).wroteReal).toBe(false);
    expect(avito.simulatePriceWrite(ITEM, {
      prices: [{
        date_from: '2026-12-20',
        date_to: '2026-12-21',
        night_price: 5200,
        extra_guest_fee: 400,
        minimal_duration: 2,
      }],
    }).wroteReal).toBe(false);
    expect(avito.simulateIntervalWrite(ITEM, {
      intervals: [{ date_start: '2026-12-22', date_end: '2026-12-23', open: 1 }],
      source: 'asi',
    }, { confirmYearAheadClose: true }).wroteReal).toBe(false);
    expect(avito.simulateBaseParamsWrite(ITEM, {
      minimal_duration: 2,
      night_price: 5200,
      extra_guest_fee: 400,
      instant: { active: false },
      refund: { days: 1 },
      discount: [{ percent: 10, threshold: 3 }],
    }).wroteReal).toBe(false);
    const journal = avito.transport.getRequestJournal();
    expect(journal.map((row) => row.path)).toEqual(expect.arrayContaining([
      `/core/v1/accounts/${USER}/items/${ITEM}/bookings`,
      `/realty/v1/accounts/${USER}/items/${ITEM}/prices`,
      '/realty/v1/items/intervals',
      `/realty/v1/items/${ITEM}/base`,
    ]));
    const occupancyBody = journal.find((row) => row.path.endsWith('/bookings') && row.method === 'POST')?.body as { bookings: Array<{ date?: string; date_start: string; date_end: string }> };
    expect(occupancyBody.bookings[0]?.date).toBeUndefined();
    expect(occupancyBody.bookings[0]).toEqual(expect.objectContaining({ date_start: '2026-12-20', date_end: '2026-12-21' }));
    const rates = await avito.readRates();
    expect(rates.some((day) => day.date === '2026-12-20' && day.priceAmount === 5200)).toBe(true);
    const calendar = await avito.readCalendar();
    expect(calendar.some((day) => day.date === '2026-12-20' && day.availabilityStatus === 'blocked')).toBe(true);
    await expect(avito.writePrices()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    await expect(avito.writeAvailability()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
  });

  it('reopens the simulated rate window without resetting the lifetime counter', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
      const transport = new SimulatedAvitoTransport({asiAccountId:ACCOUNT,avitoUserId:USER,maxCallsPerWindow:1});
      const req={method:'GET' as const,path:'/core/v1/items',asiAccountId:ACCOUNT,avitoUserId:USER};
      expect(transport.request(req).status).toBe(200);
      vi.advanceTimersByTime(600);
      expect(transport.request(req)).toMatchObject({status:429,retryAfterMs:400});
      vi.advanceTimersByTime(400);
      expect(transport.request(req).status).toBe(200);
      expect(transport.simulatedCallCount).toBe(3);
    } finally {vi.useRealTimers();}
  });
  it('preserves disjoint and partially updated rate dates', async () => {
    const avito=adapter();
    avito.simulatePriceWrite(ITEM,{prices:[{date_from:'2026-12-20',date_to:'2026-12-22',night_price:5000,minimal_duration:2}]});
    avito.simulatePriceWrite(ITEM,{prices:[{date_from:'2026-12-21',date_to:'2026-12-21',night_price:6000}]});
    const days=await avito.fetchPricingSnapshot();
    expect(days.filter(x=>x.externalObjectId===String(ITEM)).map(x=>[x.date,x.priceAmount,x.minStay])).toEqual([
      ['2026-12-20',5000,2],['2026-12-21',6000,2],['2026-12-22',5000,2],
    ]);
  });
  it('retains explicit occupied nights outside the simulated year-ahead closure', async () => {
    const avito=adapter();
    avito.simulateOccupiedNightsWrite(ITEM,['2028-01-03'],{source:'asi'});
    avito.simulateIntervalWrite(ITEM,{intervals:[{date_start:'2026-12-22',date_end:'2026-12-23',open:1}],source:'asi'},{confirmYearAheadClose:true});
    const days=await avito.fetchCalendarSnapshot();
    expect(days).toContainEqual(expect.objectContaining({externalObjectId:String(ITEM),date:'2028-01-03',availabilityStatus:'blocked'}));
  });

  it('maps official STR money fields and treats safe_deposit.tax as Avito commission on prepayment', () => {
    const facts = adapter().collectFinanceFacts([seedBooking('active')]);
    expect(facts[0]).toEqual(expect.objectContaining({
      grossMinor: 800000,
      depositOwnerMinor: 450000,
      avitoCommissionMinor: 50000,
      depositTotalMinor: 500000,
      commissionMinor: 50000,
      commissionSource: 'safe_deposit.tax',
      commissionScope: 'prepayment_safe_deposit',
      payoutMinor: null,
      commissionInOfficialContract: true,
    }));
  });

  it('keeps guest contact as a verified-identity candidate and starts lifecycle without real sends', async () => {
    const avito = adapter();
    const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY });
    const lifecycle = new AsiChannelLifecycleIntegration({
      circuit,
      staff: [{ id: 'cleaner-1', name: 'Мария', available: true, propertyIds: [PROPERTY] }],
      now: () => '2026-12-04T12:00:00.000Z',
    });
    const ingested = await ingestAvitoSnapshotIntoCircuit({ adapter: avito, circuit, lifecycle });
    expect(ingested.accepted[0]?.accepted).toBe(true);
    expect(ingested.realSends).toBe(0);
    expect(ingested.realNetwork).toBe(0);
    expect(lifecycle.getHousekeeping('11111')?.status).toBe('assigned');
    expect(lifecycle.getCommunicationDrafts('11111').every((draft) => draft.sent === false && draft.delivery === 'dry_run')).toBe(true);
    expect(REAL_SENDS_ENABLED).toBe(false);

    const candidates = avito.collectGuestContactCandidates(avito.readOfficialBookings(ITEM));
    expect(candidates[0]?.autoMerge).toBe(false);
    const linked = circuit.linkImportedBookingToGuest({
      bookingId: '11111',
      evidence: {
        telegramId: '70001',
        verifiedPhone: candidates[0]?.phone ?? undefined,
        bookingDocumentMatch: true,
        channel: 'avito',
        externalRef: candidates[0]?.guestContactRef,
        guestSafeName: candidates[0]?.guestSafeName,
      },
    });
    expect(linked.status === 'linked' || linked.status === 'created').toBe(true);
    expect(circuit.getGuestMemory(ACCOUNT, linked.guestId!)?.stayCount).toBe(1);
    expect(circuit.getGuestMemory(OTHER, linked.guestId!)).toBeNull();
  });

  it('replays identical GET snapshots, queues during disconnect, and retries official 429/500', async () => {
    const avito = adapter();
    const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY });
    const first = await ingestAvitoSnapshotIntoCircuit({ adapter: avito, circuit });
    const second = await ingestAvitoSnapshotIntoCircuit({ adapter: avito, circuit });
    expect(first.accepted[0]?.accepted).toBe(true);
    expect(second.accepted[0]?.replayed).toBe(true);

    avito.transport.disconnect();
    await expect(avito.readBookings()).rejects.toMatchObject({ code: 'avito_disconnected', retryable: true });
    avito.transport.reconnect();
    expect(await avito.readBookings()).toHaveLength(1);

    avito.transport.forceUpstreamStatus(500);
    try {
      await avito.readBookings();
      throw new Error('expected retryable 500');
    } catch (error) {
      expect(isAvitoRetryableError(error)).toBe(true);
    }

    const limited = new AvitoOfflineLiveCoreAdapter({
      asiAccountId: ACCOUNT,
      avitoUserId: USER,
      transport: new SimulatedAvitoTransport({ asiAccountId: ACCOUNT, avitoUserId: USER, seed: { items: [{ id: ITEM }] }, maxCallsPerWindow: 1 }),
    });
    await limited.listExternalProperties();
    await expect(limited.listExternalProperties()).rejects.toMatchObject({ code: 'avito_rate_limited', retryable: true });
  });

  it('isolates Avito accounts, respects red owner authority, and keeps other OTA adapters unavailable', async () => {
    const avito = adapter();
    expect(avito.transport.request({
      method: 'GET',
      path: '/core/v1/items',
      asiAccountId: OTHER,
      avitoUserId: USER,
    }).code).toBe('account_scope_mismatch');

    const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY, ownerMode: 'red' });
    const blocked = await ingestAvitoSnapshotIntoCircuit({ adapter: avito, circuit });
    expect(blocked.accepted[0]?.message).toBe('confirm_required');
    circuit.confirmAction('avito:11111:created:2026-12-10:2026-12-12:confirmed');
    circuit.confirmAction('avito:11111:updated:2026-12-10:2026-12-12:confirmed');
    const confirmed = await ingestAvitoSnapshotIntoCircuit({ adapter: avito, circuit });
    expect(confirmed.accepted[0]?.accepted).toBe(true);

    expect(createOtaQuotaAdapter('sutochno').connected).toBe(false);
    expect(createOtaQuotaAdapter('sutochno').supportsRealApi).toBe(false);
    await expect(createOtaQuotaAdapter('sutochno').writePrices()).rejects.toMatchObject({
      code: CHANNEL_MANAGER_WRITES_DISABLED_CODE,
    });
    const catalog = listUnifiedLiveCoreAdapterCatalog();
    expect(catalog.find((item) => item.id === 'avito')?.status).toBe('offline_contract_ready');
    expect(catalog.every((item) => item.connected === false && item.writePrices === false)).toBe(true);
    const prep = prepareFirstOfficialOtaAdapterDevelopment('avito');
    expect(prep.admission).toBe('blocked');
    expect(prep.liveEnabled).toBe(false);
    expect(prep.adapter.supportsRealApi).toBe(false);
    expect(REAL_OTA_PUBLISHING_ENABLED).toBe(false);
    expect(ASI_AVITO_PARTNER_ACCESS_REQUIREMENTS.scrapingForbidden).toBe(true);
    expect(ASI_AVITO_PARTNER_ACCESS_REQUIREMENTS.steps.map((step) => step.id)).toEqual(expect.arrayContaining([
      'partner_application',
      'oauth_authorization_code',
      'credentials_owner_gate',
    ]));
    for (const file of [
      'src/lib/booking-ops/channel-manager-avito-adapter.ts',
      'src/lib/booking-ops/channel-manager-avito-ingest.ts',
      'src/lib/booking-ops/channel-manager-avito-simulated-transport.ts',
    ]) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/@\/lib\/distribution/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
    }
  });
});

describe('Avito snapshot pagination',()=>{
  it('recovers Avito pages after restart and detects rate-only changes', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'avito-history-'));
    try {
      const firstAdapter = adapter(directory);
      firstAdapter.transport.seedBooking(ITEM, seedBooking('active', { avito_booking_id: 22222 }));
      const first = await firstAdapter.loadIncrementalBatch({ cursor: null, limit: 1 });
      expect(first.hasMore).toBe(true);
      const restarted = adapter(directory);
      restarted.transport.seedBooking(ITEM, seedBooking('active', { avito_booking_id: 22222 }));
      restarted.transport.seedBooking(ITEM, seedBooking('active', { avito_booking_id: 9999 }));
      expect(await restarted.loadIncrementalBatch({ cursor: null, limit: 1 })).toEqual(first);
      const second = await restarted.loadIncrementalBatch({ cursor: first.nextCursor, limit: 1 });
      expect(second.hasMore).toBe(false);
      expect([...first.bookings, ...second.bookings].map(row => row.externalBookingId).sort()).toEqual(['11111', '22222']);
      const changed = await restarted.loadIncrementalBatch({ cursor: second.nextCursor });
      expect(changed.bookings.map(row => row.externalBookingId).sort()).toEqual(['11111', '22222', '9999']);
      restarted.simulatePriceWrite(ITEM, { prices: [{ date_from: '2026-12-20', date_to: '2026-12-20', night_price: 5500 }] });
      const rates = await restarted.loadIncrementalBatch({ cursor: changed.nextCursor });
      expect(rates.nextCursor.checkpoint).not.toBe(changed.nextCursor.checkpoint);
      expect(rates.pricing.some(row => row.priceAmount === 5500)).toBe(true);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

it('rejects a lifecycle bound to a different circuit before fetching avito',async()=>{
 const a=adapter();const spy=vi.spyOn(a,'listExternalProperties');
 const first=new AsiLiveCoreOfflineCircuit({accountId:ACCOUNT,propertyId:PROPERTY});
 const other=new AsiLiveCoreOfflineCircuit({accountId:OTHER,propertyId:PROPERTY});
 await expect(ingestAvitoSnapshotIntoCircuit({adapter:a,circuit:first,lifecycle:new AsiChannelLifecycleIntegration({circuit:other})})).rejects.toMatchObject({code:'account_scope_mismatch'});
 expect(spy).not.toHaveBeenCalled();expect(other.getBookings()).toEqual([]);
});

it('denies pricing reads on a foreign injected transport',async()=>{
 const foreign=new SimulatedAvitoTransport({asiAccountId:OTHER,avitoUserId:USER});
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,transport:foreign});
 await expect(a.readRates()).rejects.toMatchObject({code:'account_scope_mismatch'});
});
it('allows an identical mapping but rejects remapping with a stable domain error',()=>{
 const a=adapter();expect(()=>a.mapListing(ITEM,PROPERTY)).not.toThrow();
 expect(()=>a.mapListing(ITEM,'other')).toThrow('listing_mapping_immutable');
});

it('captures each unique Avito listing once in a 20-listing initial snapshot',async()=>{
 const items=Array.from({length:20},(_,i)=>({id:ITEM+i,title:'fixture',status:'active'}));
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,seed:{items:[...items,items[0]]}});
 const snapshot=await a.loadInitialSnapshot();
 expect(snapshot.properties).toHaveLength(20);expect(a.simulatedCallCount).toBe(21);
});

it('coalesces concurrent initial captures and batches 45 unique listings',async()=>{
 const items=Array.from({length:45},(_,i)=>({id:ITEM+i,title:'fixture',status:'active'}));
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,seed:{items:[...items,items[0]]}});
 const [first,second]=await Promise.all([a.loadInitialSnapshot(),a.loadInitialSnapshot()]);
 expect(first.properties).toHaveLength(45);expect(second).toEqual(first);
 expect(a.simulatedCallCount).toBe(46);
 first.properties.length=0;expect(second.properties).toHaveLength(45);
},10000);

it('coalesces overlapping initial, incremental, booking, calendar and price reads',async()=>{
 const items=Array.from({length:45},(_,i)=>({id:ITEM+i,title:'fixture',status:'active'}));
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,seed:{items:[...items,items[0]]}});
 const [initial,bookings,calendar,pricing,delta]=await Promise.all([a.loadInitialSnapshot(),a.readBookings(),a.readCalendar(),a.readRates(),a.loadIncrementalBatch({cursor:null})]);
 expect(initial.properties).toHaveLength(45);expect(bookings).toEqual(initial.bookings);expect(calendar).toEqual(initial.calendar);expect(pricing).toEqual(initial.pricing);expect(delta.bookings).toEqual(initial.bookings);
 expect(a.simulatedCallCount).toBe(46);
},10000);

it('honors an already consumed low quota and fails a mixed-time capture before publication',async()=>{
 const items=[{id:ITEM,title:'fixture',status:'active'},{id:ITEM+1,title:'fixture',status:'active'}];
 const transport=new SimulatedAvitoTransport({asiAccountId:ACCOUNT,avitoUserId:USER,maxCallsPerWindow:2,seed:{items,bookingsByItemId:{[String(ITEM)]:[seedBooking('active')]}}});
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,transport});
 await a.listExternalProperties();
 const capture=a.readBookings();
 setTimeout(()=>transport.seedBooking(ITEM,seedBooking('canceled')),100);
 await expect(capture).rejects.toMatchObject({code:'avito_snapshot_changed_during_capture'});
 expect(transport.getRequestJournal().filter(x=>x.method==='GET').length).toBeLessThan(4);
 const valid=await a.readBookings();expect(valid[0].status).toBe('cancelled');
},10000);

it('discovers and queries every unique listing across multiple provider pages',async()=>{
 const items=Array.from({length:51},(_,i)=>({id:ITEM+i,title:'fixture',status:'active'}));
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,seed:{items:[...items,items[0]]}});
 const snapshot=await a.loadInitialSnapshot();expect(snapshot.properties).toHaveLength(51);
 const journal=a.transport.getRequestJournal();expect(journal.filter(x=>x.path==='/core/v1/items').map(x=>x.query?.page)).toEqual([1,2]);
 expect(journal.filter(x=>x.path.endsWith('/bookings'))).toHaveLength(51);expect(a.simulatedCallCount).toBe(53);
},10000);
it('rejects foreign requests before spending the home quota or consuming its injected failure',()=>{
 const t=new SimulatedAvitoTransport({asiAccountId:ACCOUNT,avitoUserId:USER,maxCallsPerWindow:1});
 const req={method:'GET' as const,path:'/core/v1/items',asiAccountId:ACCOUNT,avitoUserId:USER};
 t.forceUpstreamStatus(500);expect(t.request({...req,asiAccountId:OTHER}).status).toBe(403);
 expect(t.request(req).status).toBe(500);expect(t.request(req).status).toBe(429);
});

it('takes a durable account slot for every managed read and fails closed on quota errors',async()=>{
 const take=vi.fn().mockResolvedValue({allowed:true,retryAfterMs:0});
 const a=new AvitoOfflineLiveCoreAdapter({asiAccountId:ACCOUNT,avitoUserId:USER,seed:{items:[{id:ITEM,title:'fixture'}]},readQuota:{take}});
 await Promise.all([a.readBookings(),a.readCalendar(),a.readRates()]);
 expect(take).toHaveBeenCalledTimes(2);expect(take).toHaveBeenNthCalledWith(1,ACCOUNT);expect(a.simulatedCallCount).toBe(2);
 expect(()=>a.readOfficialBookings(ITEM)).toThrow('avito_durable_quota_requires_async_read');
 take.mockRejectedValueOnce(Error('quota store unavailable'));
 await expect(a.listExternalProperties()).rejects.toThrow('quota store unavailable');expect(a.simulatedCallCount).toBe(2);
});
