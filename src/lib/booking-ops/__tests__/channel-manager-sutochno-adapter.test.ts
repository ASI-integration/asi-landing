import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('sutochno adapter must not call supabase');
    },
    rpc: () => {
      throw new Error('sutochno adapter must not call supabase rpc');
    },
  },
}));

import {
  ASI_SUTOCHNO_PARTNER_ACCESS_REQUIREMENTS,
  SUTOCHNO_METHODS_NOT_IN_PUBLIC_CONTRACT,
  SUTOCHNO_OFFICIAL_CHANNEL_MANAGERS,
  SUTOCHNO_OFFICIAL_METHODS,
  SUTOCHNO_ONE_CM_CODE,
  SUTOCHNO_UNPUBLISHED_OBJECT_CODE,
} from '../channel-manager-sutochno-contract';
import {
  SutochnoOfflineLiveCoreAdapter,
  isSutochnoRetryableError,
} from '../channel-manager-sutochno-adapter';
import { ingestSutochnoSnapshotIntoCircuit } from '../channel-manager-sutochno-ingest';
import { SimulatedSutochnoTransport } from '../channel-manager-sutochno-simulated-transport';
import { AsiChannelLifecycleIntegration, REAL_SENDS_ENABLED } from '../channel-manager-lifecycle-integration';
import { AsiLiveCoreOfflineCircuit } from '../channel-manager-offline-circuit';
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  createOtaQuotaAdapter,
  listUnifiedLiveCoreAdapterCatalog,
} from '../channel-manager-ota-adapters';
import { REAL_OTA_PUBLISHING_ENABLED } from '../channel-publishing-preparation';

const ACCOUNT = 'acct-sutochno-1';
const OTHER = 'acct-sutochno-2';
const PROPERTY = 'prop-sutochno-1';
const OWNER = 'owner-44011';
const OBJECT = '88011';

function occupancy(uid = 'busy-11111', extra: Record<string, string> = {}) {
  return {
    prodid: '-//Sutochno//Occupancy//RU',
    calscale: 'GREGORIAN' as const,
    events: [{
      uid,
      dtstart: extra.dtstart ?? '2026-12-10',
      dtend: extra.dtend ?? '2026-12-12',
      status: (extra.status ?? 'CONFIRMED') as 'CONFIRMED' | 'CANCELLED' | 'TENTATIVE',
    }],
  };
}

function adapter(historyDirectory?: string) {
  return new SutochnoOfflineLiveCoreAdapter({
    asiAccountId: ACCOUNT,
    historyDirectory,
    sutochnoOwnerId: OWNER,
    listingMap: { [OBJECT]: PROPERTY },
    seed: {
      listings: [{
        objectId: OBJECT,
        title: 'Квартира у вокзала',
        objectKind: 'apartment',
        publishedOnSutochno: true,
      }],
      occupancyByObjectId: { [OBJECT]: occupancy() },
    },
  });
}

describe('Sutochno official offline Live Core adapter', () => {
  it('records only confirmed public methods and refuses invented REST, scraping and hourly methods', () => {
    const ids = SUTOCHNO_OFFICIAL_METHODS.map((item) => item.id);
    expect(ids).toEqual(['get_ical_export', 'publish_ical_import_feed', 'bind_sync_key']);
    expect(ids).not.toEqual(expect.arrayContaining([...SUTOCHNO_METHODS_NOT_IN_PUBLIC_CONTRACT]));
    expect(SUTOCHNO_OFFICIAL_CHANNEL_MANAGERS).toContain('Bnovo.ru');
    expect(SUTOCHNO_OFFICIAL_CHANNEL_MANAGERS.join(' ')).not.toMatch(/ASI/);
    const sutochno = adapter();
    expect(() => sutochno.rejectUnofficialMethod('rest_write_prices')).toThrowError(/публичном контракте/);
    expect(sutochno.transport.request({
      method: 'POST',
      path: '/api/v1/prices',
      asiAccountId: ACCOUNT,
      sutochnoOwnerId: OWNER,
      body: { prices: [{ night_price: 5000 }] },
    }).code).toBe('method_not_in_official_contract');
    expect(() => sutochno.rejectSecondTariff()).toThrowError(/один тариф/);
    expect(() => sutochno.rejectInventedFinance()).toThrowError(/не содержит выплат/);
  });

  it('imports published objects through owner sync-key mapping without a live connection', async () => {
    const sutochno = adapter();
    const binding = {
      objectId: OBJECT,
      propertyId: PROPERTY,
      objectKind: 'apartment' as const,
      syncKey: 'sync-key-apartment-88011',
      publishedOnSutochno: true,
    };
    expect(sutochno.bindSyncKey(binding)).toEqual({ result: 'success', wroteReal: false });
    expect(sutochno.bindSyncKey(binding)).toEqual({ result: 'success', wroteReal: false });
    expect(sutochno.mapListingToProperty(OBJECT, PROPERTY)).toEqual({ result: 'success', wroteReal: false });
    const conflict = { result: 'rejected', code: 'listing_mapping_conflict', wroteReal: false };
    expect(sutochno.bindSyncKey({ ...binding, propertyId: 'other-property' })).toEqual(conflict);
    expect(sutochno.mapListingToProperty(OBJECT, 'other-property')).toEqual(conflict);
    expect(sutochno.matchedPropertyId(OBJECT)).toBe(PROPERTY);
    expect(Object.isFrozen(sutochno.listingMap)).toBe(true);
    await sutochno.loadInitialSnapshot();
    expect(sutochno.mapListingToProperty('new-object', PROPERTY)).toEqual({
      result: 'rejected', code: 'listing_mapping_locked', wroteReal: false,
    });
    expect(sutochno.matchedPropertyId('new-object')).toBeNull();
    const listings = await sutochno.listExternalProperties();
    expect(listings).toEqual([expect.objectContaining({
      externalObjectId: OBJECT,
      propertySetupId: PROPERTY,
      title: 'Квартира у вокзала',
    })]);
    expect(sutochno.unmatchedListings(listings)).toEqual([]);
    expect(sutochno.connected).toBe(false);
    expect(sutochno.supportsRealApi).toBe(false);
    expect(sutochno.networkCalls).toBe(0);

    const unpublished = new SutochnoOfflineLiveCoreAdapter({
      asiAccountId: ACCOUNT,
      sutochnoOwnerId: OWNER,
      seed: {
        listings: [{ objectId: 'draft', objectKind: 'apartment', publishedOnSutochno: false }],
      },
    });
    expect(() => unpublished.bindSyncKey({
      objectId: 'draft',
      propertyId: PROPERTY,
      objectKind: 'apartment',
      syncKey: 'sync-key-draft',
    })).toThrowError(/409/);
    try {
      unpublished.bindSyncKey({
        objectId: 'draft',
        propertyId: PROPERTY,
        objectKind: 'apartment',
        syncKey: 'sync-key-draft',
      });
    } catch (error) {
      expect(error).toMatchObject({ code: SUTOCHNO_UNPUBLISHED_OBJECT_CODE });
    }
  });

  it('reads new, changed and canceled occupancy events from official iCal export', async () => {
    const sutochno = adapter();
    const created = await sutochno.readBookings();
    expect(created[0]).toEqual(expect.objectContaining({
      externalBookingId: 'busy-11111',
      status: 'confirmed',
      changeKind: 'created',
      guestContactRef: 'sutochno-ical:busy-11111',
      guestSafeName: null,
    }));

    sutochno.transport.seedOccupancy(OBJECT, occupancy('busy-11111', { dtend: '2026-12-13' }));
    const updated = await sutochno.readBookings();
    expect(updated[0]?.changeKind).toBe('updated');
    expect(updated[0]?.checkOutDate).toBe('2026-12-13');

    sutochno.transport.seedOccupancy(OBJECT, occupancy('busy-11111', { status: 'CANCELLED', dtend: '2026-12-13' }));
    const canceled = await sutochno.readBookings();
    expect(canceled[0]?.status).toBe('cancelled');
    expect(canceled[0]?.changeKind).toBe('cancelled');

    const removal = adapter();
    await removal.readBookings();
    removal.transport.seedOccupancy(OBJECT, { prodid: '-//Sutochno//Occupancy//RU', events: [] });
    const removed = await removal.readBookings();
    expect(removed.some((row) => row.externalBookingId === 'busy-11111' && row.status === 'cancelled')).toBe(true);
  });

  it('scopes disappearance to its own calendar and preserves it when a snapshot read fails partway', async () => {
    const otherObject = '88012';
    const sutochno = new SutochnoOfflineLiveCoreAdapter({
      asiAccountId: ACCOUNT,
      sutochnoOwnerId: OWNER,
      seed: {
        listings: [OBJECT, otherObject].map((objectId) => ({
          objectId,
          objectKind: 'apartment' as const,
          publishedOnSutochno: true,
        })),
        occupancyByObjectId: {
          [OBJECT]: occupancy('first-event'),
          [otherObject]: occupancy('second-event'),
        },
      },
    });
    const first = expect.objectContaining({ externalObjectId: OBJECT, externalBookingId: 'first-event' });
    const second = expect.objectContaining({ externalObjectId: otherObject, externalBookingId: 'second-event' });
    expect(await sutochno.readBookings()).toEqual([first, second]);

    sutochno.transport.seedOccupancy(OBJECT, { prodid: '-//ASI//empty', events: [] });
    const request = sutochno.transport.request.bind(sutochno.transport);
    vi.spyOn(sutochno.transport, 'request')
      .mockImplementationOnce(request)
      .mockReturnValueOnce({
        status: 500,
        body: { error: 'upstream' },
        retryable: true,
        officialMethod: 'get_ical_export',
      });
    await expect(sutochno.readBookings()).rejects.toMatchObject({ status: 500, retryable: true });
    expect(await sutochno.readBookings()).toEqual([
      expect.objectContaining({ externalObjectId: OBJECT, externalBookingId: 'first-event', status: 'cancelled', changeKind: 'cancelled' }),
      expect.objectContaining({ externalObjectId: otherObject, externalBookingId: 'second-event', status: 'confirmed' }),
    ]);
    expect(await sutochno.readBookings()).toEqual([
      expect.objectContaining({externalObjectId:OBJECT,externalBookingId:'first-event',status:'cancelled'}),
      second,
    ]);
  });

  it('syncs occupancy through the simulated iCal import feed and keeps rates unpublished', async () => {
    const sutochno = adapter();
    expect(sutochno.simulateOccupiedNightsWrite(OBJECT, [{
      uid: 'busy-20261220',
      dtstart: '2026-12-20',
      dtend: '2026-12-21',
    }]).wroteReal).toBe(false);
    const journal = sutochno.transport.getRequestJournal();
    expect(journal.map((row) => row.path)).toContain('/ical/import-feed');
    const calendar = await sutochno.readCalendar();
    expect(calendar.some((day) => day.date === '2026-12-20' && day.availabilityStatus === 'blocked')).toBe(true);
    expect(await sutochno.readRates()).toEqual([]);
    expect(sutochno.capabilities).toMatchObject({ writePrices: false, writeAvailability: false });
    await expect(sutochno.writePrices()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
    await expect(sutochno.writeAvailability()).rejects.toMatchObject({ code: CHANNEL_MANAGER_WRITES_DISABLED_CODE });
  });

  it('does not invent finance or guest identity from iCal and starts lifecycle without real sends', async () => {
    const sutochno = adapter();
    expect(sutochno.collectFinanceFacts()).toEqual([]);
    const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY });
    const lifecycle = new AsiChannelLifecycleIntegration({
      circuit,
      staff: [{ id: 'cleaner-1', name: 'Мария', available: true, propertyIds: [PROPERTY] }],
      now: () => '2026-12-04T12:00:00.000Z',
    });
    const ingested = await ingestSutochnoSnapshotIntoCircuit({ adapter: sutochno, circuit, lifecycle });
    expect(ingested.accepted[0]?.accepted).toBe(true);
    expect(ingested.financeCommissionInvented).toBe(false);
    expect(ingested.realSends).toBe(0);
    expect(ingested.realNetwork).toBe(0);
    expect(lifecycle.getHousekeeping('busy-11111')?.status).toBe('assigned');
    expect(lifecycle.getCommunicationDrafts('busy-11111').every((draft) => draft.sent === false && draft.delivery === 'dry_run')).toBe(true);
    expect(REAL_SENDS_ENABLED).toBe(false);

    const candidates = sutochno.collectGuestContactCandidates(await sutochno.readBookings());
    expect(candidates[0]).toEqual(expect.objectContaining({
      autoMerge: false,
      identityFromIcal: false,
      phone: null,
      email: null,
    }));
  });

  it('replays identical iCal snapshots, queues during disconnect, and retries official 429/500', async () => {
    const sutochno = adapter();
    const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY });
    const first = await ingestSutochnoSnapshotIntoCircuit({ adapter: sutochno, circuit });
    const second = await ingestSutochnoSnapshotIntoCircuit({ adapter: sutochno, circuit });
    expect(first.accepted[0]?.accepted).toBe(true);
    expect(second.accepted[0]?.replayed).toBe(true);

    sutochno.transport.disconnect();
    await expect(sutochno.readBookings()).rejects.toMatchObject({ code: 'sutochno_disconnected', retryable: true });
    sutochno.transport.reconnect();
    expect(await sutochno.readBookings()).toHaveLength(1);

    sutochno.transport.forceUpstreamStatus(500);
    try {
      await sutochno.readBookings();
      throw new Error('expected retryable 500');
    } catch (error) {
      expect(isSutochnoRetryableError(error)).toBe(true);
    }

    const limited = new SutochnoOfflineLiveCoreAdapter({
      asiAccountId: ACCOUNT,
      sutochnoOwnerId: OWNER,
      transport: new SimulatedSutochnoTransport({
        asiAccountId: ACCOUNT,
        sutochnoOwnerId: OWNER,
        seed: { listings: [{ objectId: OBJECT, objectKind: 'apartment', publishedOnSutochno: true }] },
        maxCallsPerWindow: 1,
      }),
    });
    await limited.readBookings();
    await expect(limited.readBookings()).rejects.toMatchObject({ code: 'sutochno_rate_limited', retryable: true });
  });

  it.each([
    { asiAccountId: OTHER, sutochnoOwnerId: OWNER },
    { asiAccountId: ACCOUNT, sutochnoOwnerId: 'other-owner' },
  ])('rejects listing and occupancy reads with a mismatched transport identity', async (identity) => {
    const { transport } = adapter();
    const mismatched = new SutochnoOfflineLiveCoreAdapter({ ...identity, transport });
    await expect(mismatched.listExternalProperties()).rejects.toMatchObject({
      code: 'account_scope_mismatch', status: 403, retryable: false,
    });
    expect(() => mismatched.readOfficialOccupancy(OBJECT)).toThrowError(expect.objectContaining({
      code: 'account_scope_mismatch', status: 403, retryable: false,
    }));
  });

  it('isolates Sutochno accounts, hotel vs apartment keys, red owner authority and Avito package files', async () => {
    const sutochno = adapter();
    expect(sutochno.transport.request({
      method: 'GET',
      path: '/ical/export',
      query: { objectId: OBJECT },
      asiAccountId: OTHER,
      sutochnoOwnerId: OWNER,
    }).code).toBe('account_scope_mismatch');

    const hotel = new SutochnoOfflineLiveCoreAdapter({
      asiAccountId: ACCOUNT,
      sutochnoOwnerId: OWNER,
      seed: {
        listings: [
          { objectId: 'cat-1', title: 'Стандарт', objectKind: 'hotel_category', hotelId: 'hotel-1', publishedOnSutochno: true },
          { objectId: 'cat-2', title: 'Люкс', objectKind: 'hotel_category', hotelId: 'hotel-1', publishedOnSutochno: true },
        ],
      },
    });
    hotel.bindSyncKey({
      objectId: 'cat-1',
      propertyId: 'prop-cat-1',
      hotelId: 'hotel-1',
      objectKind: 'hotel_category',
      syncKey: 'hotel-shared-key',
      publishedOnSutochno: true,
    });
    expect(() => hotel.bindSyncKey({
      objectId: 'cat-2',
      propertyId: 'prop-cat-2',
      hotelId: 'hotel-1',
      objectKind: 'hotel_category',
      syncKey: 'other-key',
      publishedOnSutochno: true,
    })).toThrowError(/409/);
    try {
      hotel.bindSyncKey({
        objectId: 'cat-2',
        propertyId: 'prop-cat-2',
        hotelId: 'hotel-1',
        objectKind: 'hotel_category',
        syncKey: 'other-key',
        publishedOnSutochno: true,
      });
    } catch (error) {
      expect(error).toMatchObject({ code: SUTOCHNO_ONE_CM_CODE });
    }

    const circuit = new AsiLiveCoreOfflineCircuit({ accountId: ACCOUNT, propertyId: PROPERTY, ownerMode: 'red' });
    const blocked = await ingestSutochnoSnapshotIntoCircuit({ adapter: sutochno, circuit });
    expect(blocked.accepted[0]?.message).toBe('confirm_required');
    circuit.confirmAction('sutochno:busy-11111:created:2026-12-10:2026-12-12:confirmed');
    circuit.confirmAction('sutochno:busy-11111:updated:2026-12-10:2026-12-12:confirmed');
    const confirmed = await ingestSutochnoSnapshotIntoCircuit({ adapter: sutochno, circuit });
    expect(confirmed.accepted[0]?.accepted).toBe(true);

    expect(createOtaQuotaAdapter('sutochno').connected).toBe(false);
    const catalog = listUnifiedLiveCoreAdapterCatalog();
    expect(catalog.find((item) => item.id === 'sutochno')?.status).toBe('offline_contract_ready');
    expect(catalog.find((item) => item.id === 'avito')?.status).toBe('offline_contract_ready');
    expect(catalog.every((item) => item.connected === false && item.writePrices === false)).toBe(true);
    expect(REAL_OTA_PUBLISHING_ENABLED).toBe(false);
    expect(ASI_SUTOCHNO_PARTNER_ACCESS_REQUIREMENTS.asiOnOfficialWhitelist).toBe(false);
    expect(ASI_SUTOCHNO_PARTNER_ACCESS_REQUIREMENTS.scrapingForbidden).toBe(true);
    expect(ASI_SUTOCHNO_PARTNER_ACCESS_REQUIREMENTS.steps.map((step) => step.id)).toEqual(expect.arrayContaining([
      'partner_whitelist',
      'sync_key_per_object',
      'credentials_owner_gate',
    ]));

    for (const file of [
      'src/lib/booking-ops/channel-manager-sutochno-adapter.ts',
      'src/lib/booking-ops/channel-manager-sutochno-ingest.ts',
      'src/lib/booking-ops/channel-manager-sutochno-simulated-transport.ts',
      'src/lib/booking-ops/channel-manager-avito-adapter.ts',
      'src/lib/booking-ops/channel-manager-avito-contract.ts',
    ]) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8');
      expect(source).not.toMatch(/@\/lib\/distribution/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
    }
  });
});

describe('Sutochno snapshot pagination',()=>{
  it('recovers pages after restart and emits disappearance independently of reads', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sutochno-history-'));
    try {
      const firstAdapter = adapter(directory);
      const before = occupancy('first');
      before.events.push(...occupancy('second').events);
      firstAdapter.transport.seedOccupancy(OBJECT, before);
      const first = await firstAdapter.loadIncrementalBatch({ cursor: null, limit: 1 });
      expect(first.hasMore).toBe(true);

      const restarted = adapter(directory);
      restarted.transport.seedOccupancy(OBJECT, before);
      await restarted.readBookings();
      const after = occupancy('second');
      after.events.push(...occupancy('new').events);
      restarted.transport.seedOccupancy(OBJECT, after);
      await restarted.readBookings();
      await restarted.loadInitialSnapshot();

      expect(await restarted.loadIncrementalBatch({ cursor: null, limit: 1 })).toEqual(first);
      const second = await restarted.loadIncrementalBatch({ cursor: first.nextCursor, limit: 1 });
      expect(second.hasMore).toBe(false);
      expect([...first.bookings, ...second.bookings].map(row => row.externalBookingId).sort()).toEqual(['first', 'second']);
      const changed = await restarted.loadIncrementalBatch({ cursor: second.nextCursor });
      expect(changed.bookings).toEqual(expect.arrayContaining([
        expect.objectContaining({ externalBookingId: 'first', status: 'cancelled' }),
        expect.objectContaining({ externalBookingId: 'new' }),
      ]));
      const foreign = new SutochnoOfflineLiveCoreAdapter({
        asiAccountId: 'foreign-account', sutochnoOwnerId: OWNER,
        listingMap: { [OBJECT]: PROPERTY }, historyDirectory: directory,
      });
      await expect(foreign.loadIncrementalBatch({ cursor: first.nextCursor })).rejects.toThrow('offline_snapshot_scope_mismatch');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

it('rejects a lifecycle bound to a different circuit before fetching sutochno',async()=>{
 const a=adapter();const spy=vi.spyOn(a,'listExternalProperties');
 const first=new AsiLiveCoreOfflineCircuit({accountId:ACCOUNT,propertyId:PROPERTY});
 const other=new AsiLiveCoreOfflineCircuit({accountId:OTHER,propertyId:PROPERTY});
 await expect(ingestSutochnoSnapshotIntoCircuit({adapter:a,circuit:first,lifecycle:new AsiChannelLifecycleIntegration({circuit:other})})).rejects.toMatchObject({code:'account_scope_mismatch'});
 expect(spy).not.toHaveBeenCalled();expect(other.getBookings()).toEqual([]);
});

import {parseSutochnoIcal} from '../channel-manager-sutochno-schema-validator';
it.each(['BEGIN:VCALENDAR\nVERSION:2.0','BEGIN:VCALENDAR\nEND:VCALENDAR\nBEGIN:VCALENDAR\nEND:VCALENDAR'])('rejects incomplete or concatenated calendars: %s',value=>{expect(()=>parseSutochnoIcal(value)).toThrow();});

it('rejects line injection in serialized calendar fields',async()=>{
 const {serializeSutochnoIcal}=await import('../channel-manager-sutochno-schema-validator');
 const doc=occupancy();expect(()=>serializeSutochnoIcal({...doc,events:[{...doc.events[0],summary:'note\nDTEND:20261230'}]})).toThrow();
});
it('keeps a removed booking visible on repeat reads',async()=>{
 const a=adapter();await a.readBookings();
 a.transport.seedOccupancy(OBJECT,{prodid:'-//fixture//RU',events:[]});
 expect(await a.readBookings()).toEqual(expect.arrayContaining([expect.objectContaining({externalBookingId:'busy-11111',status:'cancelled'})]));
 expect(await a.readBookings()).toEqual(expect.arrayContaining([expect.objectContaining({externalBookingId:'busy-11111',status:'cancelled'})]));
});

it('rejects unknown listing writes and isolates mutable response documents',()=>{
 const t=adapter().transport;
 const req={method:'PUT' as const,path:'/ical/import-feed',asiAccountId:ACCOUNT,sutochnoOwnerId:OWNER,body:occupancy()};
 expect(t.request({...req,query:{objectId:'missing'}}).status).toBe(409);
 const response=t.request({...req,query:{objectId:OBJECT}});
 expect(response.status).toBe(200);
 (response.body as {document:ReturnType<typeof occupancy>}).document.events.length=0;
 (req.body).events.length=0;
 expect(t.snapshot().occupancyByObjectId[OBJECT].events).toHaveLength(1);
});
it('enforces configured hotel membership even when the caller omits it',()=>{
 const t=new SimulatedSutochnoTransport({asiAccountId:ACCOUNT,sutochnoOwnerId:OWNER,seed:{listings:[{objectId:'a',objectKind:'hotel_category',hotelId:'hotel',publishedOnSutochno:true},{objectId:'b',objectKind:'hotel_category',hotelId:'hotel',publishedOnSutochno:true}]}});
 const req={method:'OWNER_BINDING' as const,path:'/owner/sync-key',asiAccountId:ACCOUNT,sutochnoOwnerId:OWNER};
 const a={objectId:'a',propertyId:'p1',objectKind:'hotel_category',syncKey:'shared'};
 expect(t.request({...req,body:a}).status).toBe(200);
 expect(t.request({...req,body:{...a,objectId:'b',propertyId:'p2',syncKey:'different'}}).status).toBe(409);
 expect(t.request({...req,body:{...a,objectId:'b',propertyId:'p2',hotelId:'foreign'}}).status).toBe(409);
 expect(t.request({...req,body:{...a,objectId:'b',propertyId:'p2'}}).status).toBe(200);
 expect(t.snapshot().bindingsByObjectId.b.hotelId).toBe('hotel');
});

it('rolls back the entire offline snapshot and lifecycle drafts if a later booking conflicts',async()=>{
 const s=adapter(); const circuit=new AsiLiveCoreOfflineCircuit({accountId:ACCOUNT,propertyId:PROPERTY});
 const lifecycle=new AsiChannelLifecycleIntegration({circuit});
 circuit.applyEvent({externalBookingId:'occupied',propertyId:PROPERTY,checkInDate:'2026-12-10',checkOutDate:'2026-12-12',status:'confirmed',changeKind:'created',channel:'manual',op:'created'});
 const doc=occupancy('free',{dtstart:'2026-12-20',dtend:'2026-12-22'});doc.events.push(...occupancy('conflict').events);s.transport.seedOccupancy(OBJECT,doc);
 const before=structuredClone(circuit.snapshot());const r=await ingestSutochnoSnapshotIntoCircuit({adapter:s,circuit,lifecycle});
 expect(r.accepted).toHaveLength(2);expect(r.accepted.every(x=>!x.accepted)).toBe(true);expect(circuit.snapshot()).toEqual(before);
 expect(lifecycle.getCommunicationDrafts('free')).toHaveLength(0);expect(lifecycle.getHousekeeping('free')).toBeNull();
});
