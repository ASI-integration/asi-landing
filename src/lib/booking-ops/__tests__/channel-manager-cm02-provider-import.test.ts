import { describe,expect,it } from 'vitest';
import {CM02_SOURCES,CM02_FORMAT,CM02_SOURCE_CONTRACTS,validateCm02Config,normalizeCm02Export,Cm02NormalizedExportAdapter,cm02ManualRows,type Cm02Source,type Cm02ConnectionConfig,type Cm02Export} from '../channel-manager-provider-import';
import {createOtaQuotaAdapter,createTransitionalChannelManagerAdapter} from '../channel-manager-ota-adapters';

function config(source:Cm02Source):Cm02ConnectionConfig {
  return {source,accountId:'owner-A',connectionId:'connection-A',providerAccountRef:'provider-owner-A',
    mappings:[{externalObjectId:'listing-1',propertySetupId:'property-A'}],access:{kind:'normalized_export'}};
}
function snapshot(source:Cm02Source):Cm02Export {
  return {format:CM02_FORMAT,source,providerAccountRef:'provider-owner-A',
    objects:[{externalObjectId:'listing-1',title:'Fixture flat',city:'Тверь',status:'active',capacity:3}],
    bookings:[{externalBookingId:'booking-1',externalObjectId:'listing-1',checkInDate:'2026-12-10',checkOutDate:'2026-12-12',status:'confirmed',guestCount:2}],
    calendar:[{externalObjectId:'listing-1',date:'2026-12-10',availabilityStatus:'booked'}],
    pricing:[{externalObjectId:'listing-1',date:'2026-12-10',priceMinor:456789,currency:'RUB',minStay:2}]};
}
describe('CM-02 ASI normalized interchange (not official provider payloads)',()=>{
  it.each(CM02_SOURCES)('%s imports all four sections through existing adapter contract',async source=>{
    const input={config:config(source),snapshot:snapshot(source)};
    const a=source==='bnovo'||source==='realtycalendar'||source==='travelline'
      ?createTransitionalChannelManagerAdapter(source,input):createOtaQuotaAdapter(source,input);
    const s=await a.loadInitialSnapshot();
    expect(s.properties).toEqual([expect.objectContaining({externalObjectId:source+':listing-1',propertySetupId:'property-A'})]);
    expect(s.bookings).toEqual([expect.objectContaining({externalBookingId:source+':booking-1',externalObjectId:source+':listing-1',status:'confirmed'})]);
    expect(s.calendar).toEqual([expect.objectContaining({availabilityStatus:'booked',date:'2026-12-10'})]);
    expect(s.pricing).toEqual([expect.objectContaining({priceAmount:4567.89,currency:'RUB',minStay:2})]);
    expect(await a.listExternalProperties()).toEqual(s.properties);
    expect(await a.readBookings()).toEqual(s.bookings);
    expect(await a.readCalendar()).toEqual(s.calendar);
    expect(await a.readRates()).toEqual(s.pricing);
    s.properties.length=0;
    expect(await a.listExternalProperties()).toHaveLength(1);
    expect(a.connected).toBe(false);expect(a.supportsRealApi).toBe(false);expect(a.networkCalls).toBe(0);
    expect(a.capabilities.webhooks).toBe(false);expect(a.capabilities.incrementalCursor).toBe(false);
    await expect(a.writePrices()).rejects.toMatchObject({code:'writes_disabled'});
    await expect(a.writeAvailability()).rejects.toMatchObject({code:'writes_disabled'});
    expect(cm02ManualRows(await a.loadInitialSnapshot()).pricing).toEqual([expect.objectContaining({price_amount:4567.89})]);
  });
  it.each(CM02_SOURCES)('%s validates only a safe vault reference, never admits API access',source=>{
    const cfg={...config(source),access:{kind:'official_read_only',safeAccessRef:'vault:cm/approved/connection-A'}};
    expect(validateCm02Config(cfg).access).toEqual(cfg.access);
    expect(()=>new Cm02NormalizedExportAdapter({config:cfg as Cm02ConnectionConfig,snapshot:snapshot(source)})).toThrow('official_api_not_admitted');
    expect(()=>validateCm02Config({...cfg,access:{kind:'official_read_only',safeAccessRef:'https://example.test/secret?token=abc'}})).toThrow('invalid_connection_config');
    expect(()=>validateCm02Config({...cfg,access:{kind:'official_read_only',safeAccessRef:'raw-secret'}})).toThrow('invalid_connection_config');
    expect(()=>validateCm02Config({...cfg,access:{...cfg.access,apiKey:'sensitive'}})).toThrow('invalid_connection_config');
  });
  it('distinguishes known schema provenance from pending partner specifications',()=>{
    expect(CM02_SOURCE_CONTRACTS.avito.wireContract).toBe('existing_offline_avito');
    expect(CM02_SOURCE_CONTRACTS.sutochno.rates).toBe('normalized_export_only');
    expect(CM02_SOURCES.filter(s=>CM02_SOURCE_CONTRACTS[s].wireContract==='partner_spec_required')).toHaveLength(6);
  });
  it.each([
    ['missing-section',s=>{delete s.pricing;}],
    ['non-array',s=>{s.calendar={};}],
    ['unknown-source-field',s=>{s.apiKey='secret-marker';}],
    ['duplicate-object',s=>{s.objects.push({...s.objects[0]});}],
    ['duplicate-booking',s=>{s.bookings.push({...s.bookings[0]});}],
    ['duplicate-rate',s=>{s.pricing.push({...s.pricing[0]});}],
    ['duplicate-day',s=>{s.calendar.push({...s.calendar[0]});}],
    ['invalid-date',s=>{s.calendar[0].date='2026-02-30';}],
    ['reversed-stay',s=>{s.bookings[0].checkOutDate='2026-12-09';}],
    ['unknown-object',s=>{s.bookings[0].externalObjectId='unmapped';}],
    ['foreign-property',s=>{s.objects[0].propertySetupId='foreign';}],
    ['raw-secret',s=>{s.objects[0].title='token: secret-marker';}],
    ['raw-contact',s=>{s.bookings[0].guestPhone='123';}],
    ['noncanonical-status',s=>{s.bookings[0].status='maybe';}],
    ['negative-rate',s=>{s.pricing[0].priceMinor=-1;}],
    ['fractional-minor',s=>{s.pricing[0].priceMinor=1.5;}],
    ['currency-conversion',s=>{s.pricing[0].currency='USD';}],
    ['bad-availability',s=>{s.calendar[0].availabilityStatus='probably_open';}],
  ] as [string,(s:any)=>void][])('fails closed for %s without echoing payload',(_name,modify)=>{
    const s=snapshot('ostrovok');modify(s);
    expect(()=>normalizeCm02Export(config('ostrovok'),s)).toThrow('invalid_normalized_export');
  });
  it('rejects source, provider owner and mapping scope mismatches',()=>{
    const s=snapshot('avito');
    expect(()=>normalizeCm02Export(config('ostrovok'),s)).toThrow('account_scope_mismatch');
    expect(()=>normalizeCm02Export(config('avito'),{...s,providerAccountRef:'foreign'})).toThrow('account_scope_mismatch');
    expect(()=>normalizeCm02Export(config('avito'),{...s,objects:[{...s.objects[0],externalObjectId:'foreign'}]})).toThrow('account_scope_mismatch');
    expect(()=>createOtaQuotaAdapter('ostrovok',{config:config('avito'),snapshot:s})).toThrow('account_scope_mismatch');
    expect(()=>validateCm02Config({...config('avito'),mappings:[...config('avito').mappings,{externalObjectId:'listing-2',propertySetupId:'property-A'}]})).toThrow('invalid_connection_config');
  });
  it('supports multiple separately authorized mappings, never invents missing inventory or cancellations',()=>{
    const cfg=config('bnovo');const s=snapshot('bnovo');
    const full=normalizeCm02Export({...cfg,mappings:[...cfg.mappings,{externalObjectId:'listing-2',propertySetupId:'property-B'}]},
      {...s,objects:[...s.objects,{externalObjectId:'listing-2',status:'active'}]});
    expect(full.properties.map(p=>p.propertySetupId)).toEqual(['property-A','property-B']);
    const empty=normalizeCm02Export(cfg,{...s,bookings:[],calendar:[],pricing:[]});
    expect(empty.bookings).toEqual([]);expect(empty.calendar).toEqual([]);expect(empty.pricing).toEqual([]);
  });
});

it('carries independent contact revision and opaque reference through normalized import',()=>{
 const s=snapshot('sutochno');const booking=s.bookings[0];Object.assign(booking,{guestSafeName:'Guest A',guestContactRef:'contact:opaque-1',externalRevision:11,contactRevision:7});
 const normalized=normalizeCm02Export(config('sutochno'),s);
 expect(normalized.bookings[0]).toMatchObject({externalRevision:11,contactRevision:7,guestContactRef:'contact:opaque-1'});
 expect(cm02ManualRows(normalized).bookings?.[0]).toMatchObject({external_revision:11,contact_revision:7,guest_contact_ref:'contact:opaque-1'});
 expect(()=>normalizeCm02Export(config('sutochno'),{...s,bookings:[{...booking,contactRevision:0}]})).toThrow('invalid_normalized_export');
 expect(()=>normalizeCm02Export(config('sutochno'),{...s,bookings:[{...booking,guestContactRef:'123456789'}]})).toThrow('invalid_normalized_export');
});
