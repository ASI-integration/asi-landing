import { beforeEach, describe, expect, it, vi } from 'vitest';

// Keep external effects forbidden. Only the two *mocked* bridge boundaries are
// allowed through this test-specific mock; no production transport/DB is used.
const h = vi.hoisted(() => ({
  connection: vi.fn(), scope: vi.fn(), scopeCurrent: vi.fn(),
  account: vi.fn(), session: vi.fn(), factory: vi.fn(), sync: vi.fn(),
  getItem: vi.fn(), getBookings: vi.fn(), listItems: vi.fn(), fetchIcal: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/safety/no-external-effects', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/safety/no-external-effects')>();
  return { ...actual, guardExternalEffect(boundary: string) {
    if (['avito.readOnlyLiveCoreBridge', 'sutochno.icalReadOnlyBridge'].includes(boundary)) return;
    return actual.guardExternalEffect(boundary);
  } };
});
vi.mock('@/lib/auth', () => ({ getSession: h.session }));
vi.mock('@/lib/accounts', () => ({ resolveAccountIdForUser: h.account }));
vi.mock('../channel-manager-access-import', async (importOriginal) => ({
  ...await importOriginal<typeof import('../channel-manager-access-import')>(),
  getChannelManagerConnectionStatus: h.connection,
}));
vi.mock('../channel-manager-scope', () => ({
  resolveChannelManagerConnectionScope: h.scope,
  assertChannelManagerConnectionScopeCurrent: h.scopeCurrent,
}));
vi.mock('../channel-manager-avito-http-transport', () => ({ createAvitoReadTransportForCurrentAccount: h.factory }));
vi.mock('../channel-manager-live-core', () => ({
  CHANNEL_MANAGER_WRITES_DISABLED_CODE: 'channel_manager_writes_disabled',
  rejectLiveCoreOutboundWrite: vi.fn(async () => { throw Error('channel_manager_writes_disabled'); }),
  runChannelManagerInitialSync: h.sync,
}));
vi.mock('../provider-ingress-676', () => ({ fetchConfiguredIcal676: h.fetchIcal }));

import {
  pullAvitoReadOnlyToLiveCore, pullSutochnoIcalReadOnlyToLiveCore,
  mapAvitoBookingsToManualSnapshot, mapSutochnoIcalToManualSnapshot,
  runReadOnlyFinancialStatementReconcile, getMinimalProviderIntegrationKitStatus,
} from '../provider-integration-kit';
const id = (n: string) => n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const scope = { connectionId: id('1'), accountId: id('2'), propertyId: id('3'), ownerSetupId: id('4'), propertySetupId: id('5') };
const binding = { ...scope, providerAccountRef: 'pilot', avitoAccountId: id('6'), credentialId: id('7'), itemId: 101 };
const sbinding = { ...scope, providerAccountRef: 'pilot', icalUrl: 'https://sutochno.ru/ical/export?objectId=101', externalObjectId: '101' };
const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ASI_AVITO_READ_ONLY_PILOT_ENABLED: 'true', ASI_AVITO_READ_ONLY_BINDING_JSON: JSON.stringify(binding), ASI_SUTOCHNO_ICAL_READ_ONLY_ENABLED: 'true', ASI_SUTOCHNO_ICAL_READ_ONLY_BINDING_JSON: JSON.stringify(sbinding) };
const dates = { dateStart: '2027-01-01', dateEnd: '2027-01-10' };
const input = { connectionId: scope.connectionId, ...dates };
const booking = { avito_booking_id: 1, check_in: '2027-01-02', check_out: '2027-01-04', status: 'active' as const };
const conn = (sourceId = 'avito') => ({ id: scope.connectionId, provider: 'other', sourceId, providerAccountRef: 'pilot', updatedAt: '2027-01-01T10:00:00.000Z' });
const ical = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Sutochno//Occupancy//RU','BEGIN:VEVENT','UID:blocked','DTSTART;VALUE=DATE:20270102','DTEND;VALUE=DATE:20270104','SUMMARY:Blocked','END:VEVENT','END:VCALENDAR',''].join('\r\n');
const finScope = { accountId: scope.accountId, propertyId: scope.propertyId, channel: 'avito', currency: 'RUB' };
const asOf = '2027-01-01T12:00:00.000Z';
const cover = { ...finScope, asOf, complete: true as const };
const financial = { scope: finScope, asOf, coverage: { expected: cover, statement: cover, allocation: cover, bank: cover }, expectedRows: [{ reference:'B-1',status:'booked' as const,gross:100,commission:10,refund:0,dueAt:asOf }], statementRows:[{ reference:'B-1',status:'booked' as const,gross:100,commission:10,refund:0,payout:90,debt:0 }], allocationRows:[{ transferId:'T-1',amount:90,parts:[{reference:'B-1',amount:90}] }], bankRows:[{transferId:'T-1',amount:90}] };
beforeEach(() => {
  vi.resetAllMocks();
  h.connection.mockResolvedValue(conn());
  h.scope.mockResolvedValue(scope);
  h.scopeCurrent.mockResolvedValue(undefined);
  h.account.mockResolvedValue(scope.accountId);
  h.session.mockResolvedValue({ userId: 'test-actor' });
  h.factory.mockResolvedValue({ getItem:h.getItem,getBookings:h.getBookings,listItems:h.listItems });
  h.getItem.mockResolvedValue({ id: 101, title: 'Test' });
  h.getBookings.mockResolvedValue({ bookings: [booking] });
  h.sync.mockResolvedValue({ status: 'completed' });
  h.fetchIcal.mockResolvedValue(ical);
});
describe('FIX1 pinned provider boundaries', () => {
  it('no binding means no transport even with enable flag', async () => {
    await expect(pullAvitoReadOnlyToLiveCore(input,{env:{NODE_ENV:'test',ASI_AVITO_READ_ONLY_PILOT_ENABLED:'true'}})).rejects.toThrow('provider_pilot_binding_unavailable');
    expect(h.factory).not.toHaveBeenCalled();
    expect(getMinimalProviderIntegrationKitStatus({NODE_ENV:'test',ASI_AVITO_READ_ONLY_PILOT_ENABLED:'true'}).safety.avitoReadOnlyEnabled).toBe(false);
  });
  it('client-supplied credential/listing fields rejected', async () => {
    for (const extra of [{credentialId:id('8')},{avitoAccountId:id('8')},{itemId:202},{withUnpaid:false}]) {
      await expect(pullAvitoReadOnlyToLiveCore({...input,...extra},{env})).rejects.toThrow('provider_client_binding_forbidden');
    }
    expect(h.factory).not.toHaveBeenCalled();
  });
  it('one server-pinned item; no listItems or partial paid-only filter; passes exact identity to sync', async () => {
    await pullAvitoReadOnlyToLiveCore(input,{env});
    expect(h.factory).toHaveBeenCalledWith(binding.avitoAccountId,binding.credentialId);
    expect(h.listItems).not.toHaveBeenCalled();
    expect(h.getItem).toHaveBeenCalledWith(101);
    expect(h.getBookings).toHaveBeenCalledWith(101,dates.dateStart,dates.dateEnd,true);
    expect(h.sync.mock.calls[0][0]).toMatchObject({expectedProviderPull:{scope,externalObjectId:'avito:101',sourceId:'avito'},snapshot:{objects:[{external_object_id:'avito:101',property_setup_id:scope.propertySetupId}]}});
  });
  it.each(['source','accountRef','owner','property','actor','connection'])('rejects changed %s before HTTP', async (key) => {
    let request = input;
    if(key==='source')h.connection.mockResolvedValue(conn('sutochno'));
    if(key==='accountRef')h.connection.mockResolvedValue({...conn(),providerAccountRef:'other'});
    if(key==='owner')h.scope.mockResolvedValue({...scope,ownerSetupId:id('8')});
    if(key==='property')h.scope.mockResolvedValue({...scope,propertyId:id('8')});
    if(key==='actor')h.account.mockResolvedValue(id('8'));
    if(key==='connection')request={...input,connectionId:id('8')};
    await expect(pullAvitoReadOnlyToLiveCore(request,{env})).rejects.toThrow(/provider_.*scope_mismatch/);
    expect(h.factory).not.toHaveBeenCalled();expect(h.sync).not.toHaveBeenCalled();
  });
  it('wrong item or incomplete booking envelope rejects before sync', async () => {
    h.getItem.mockResolvedValueOnce({id:202});
    await expect(pullAvitoReadOnlyToLiveCore(input,{env})).rejects.toThrow('avito_listing_binding_mismatch');
    h.getBookings.mockResolvedValueOnce({bookings:[booking],next:'page2'});
    await expect(pullAvitoReadOnlyToLiveCore(input,{env})).rejects.toThrow('avito_bookings_payload_invalid');
    expect(h.sync).not.toHaveBeenCalled();
  });
  it('drift after HTTP rejects before sync',async()=>{
    h.connection.mockResolvedValueOnce(conn()).mockResolvedValueOnce({...conn(),updatedAt:'2027-01-01T10:01:00.000Z'});
    await expect(pullAvitoReadOnlyToLiveCore(input,{env})).rejects.toThrow('provider_pilot_scope_changed');
    expect(h.sync).not.toHaveBeenCalled();
  });
  it('two listings, missing listing bookings, and duplicate booking reject',()=>{
    const base={items:[{id:101}],bookingsByItemId:{'101':[booking]},propertySetupId:scope.propertySetupId,...dates};
    expect(()=>mapAvitoBookingsToManualSnapshot({...base,items:[{id:101},{id:202}]})).toThrow('avito_single_listing_required');
    expect(()=>mapAvitoBookingsToManualSnapshot({...base,bookingsByItemId:{'202':[booking]}})).toThrow('avito_bookings_payload_invalid');
    expect(()=>mapAvitoBookingsToManualSnapshot({...base,bookingsByItemId:{'101':[booking,booking]}})).toThrow('avito_duplicate_booking');
  });
  it('iCal uses only server URL and imports blocked nights, not bookings',async()=>{
    h.connection.mockResolvedValue(conn('sutochno'));
    const res=await pullSutochnoIcalReadOnlyToLiveCore({connectionId:scope.connectionId},{env});
    expect(h.fetchIcal).toHaveBeenCalledWith(sbinding.icalUrl,'sutochno.ru',expect.any(Function));
    expect(h.sync.mock.calls[0][0]).toMatchObject({expectedProviderPull:{externalObjectId:'sutochno:101',sourceId:'sutochno'},snapshot:{bookings:[],pricing:[],calendar:[{date:'2027-01-02',availability_status:'blocked'},{date:'2027-01-03',availability_status:'blocked'}]}});
    expect(res.eventsCount).toBe(1);
  });
  it('iCal client URL or external id is always forbidden',async()=>{
    for(const extra of [{icalUrl:'https://sutochno.ru/other'},{externalObjectId:'202'}]){
      await expect(pullSutochnoIcalReadOnlyToLiveCore({connectionId:scope.connectionId,...extra},{env})).rejects.toThrow('provider_client_binding_forbidden');
    }
    expect(h.fetchIcal).not.toHaveBeenCalled();expect(h.sync).not.toHaveBeenCalled();
  });
  it('cancelled iCal events do not fabricate free days or cancelled reservations',()=>{
    const raw=ical.replace('SUMMARY:Blocked','SUMMARY:Blocked\r\nSTATUS:CANCELLED');
    const mapped=mapSutochnoIcalToManualSnapshot({rawIcal:raw,externalObjectId:'101',propertySetupId:scope.propertySetupId});
    expect(mapped.snapshot.bookings).toEqual([]);expect(mapped.snapshot.calendar).toEqual([]);
  });
  it('consistent uploads are arithmetic only',()=>{
    const r=runReadOnlyFinancialStatementReconcile(financial);
    expect(r).toMatchObject({status:'matched',bankVerified:false,evidenceStatus:'UNVERIFIED_USER_UPLOAD',settlementClassification:'CALCULATED_NOT_BANK_VERIFIED'});
  });
  it.each(['accountId','propertyId','channel','asOf','complete'] as const)('rejects inconsistent declared %s',key=>{
    expect(()=>runReadOnlyFinancialStatementReconcile({...financial,coverage:{...financial.coverage,bank:{...cover,[key]:false}}} as never)).toThrow('statement_scope_or_cutoff');
  });
  it('missing or ambiguous evidence rejected',()=>{
    expect(()=>runReadOnlyFinancialStatementReconcile({...financial,coverage:undefined} as never)).toThrow('statement_coverage_required');
    expect(()=>runReadOnlyFinancialStatementReconcile({...financial,bankCsv:'transferId,amountKopecks,currency\nT-1,90,RUB\n'})).toThrow('statement_ambiguous_input');
  });
});
