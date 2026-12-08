import {describe,it,expect,vi,beforeEach} from 'vitest';
const f=vi.hoisted(()=>({draft:{step:3,manager:'bnovo',channels:['avito','sutochno','direct']},owner:'account-A',property:'property-A',setup:'setup-A',
 connection:{id:'connection-A',provider:'other',sourceId:'avito',providerAccountRef:null as string|null,metadata:{accountId:'account-A',cm02SourceId:'avito'} as Record<string,unknown>,updatedAt:'fixture-time',lastSuccessAt:null as string|null},
 run:vi.fn(),init:vi.fn(),listRuns:vi.fn(),conflicts:vi.fn(),scope:vi.fn(),list:vi.fn()}));
vi.mock('../service',()=>({loadDraft:async()=>f.draft}));
vi.mock('../identity',()=>({connectionPropertyId:()=>f.property}));
vi.mock('@/lib/booking-ops/channel-manager-access-import',()=>({
 initializeChannelManagerConnection:f.init,getChannelManagerConnectionStatus:async()=>f.connection,
 listChannelManagerConnections:f.list,listChannelImportRuns:f.listRuns,getChannelImportConflicts:f.conflicts,
}));
vi.mock('@/lib/booking-ops/channel-manager-scope',()=>({resolveChannelManagerConnectionScope:f.scope}));
vi.mock('@/lib/booking-ops/channel-manager-live-core',()=>({runChannelManagerInitialSync:f.run}));
vi.mock('@/lib/supabase',()=>({supabase:{from(table:string){
 let patch:Record<string,unknown>|null=null;
 const q:any={select:()=>q,eq:()=>q,is:()=>q,update:(p:Record<string,unknown>)=>{patch=p;return q;},
  maybeSingle:async()=>{
   if(table==='booking_channel_manager_connections'&&patch){if(patch.metadata)f.connection.metadata=patch.metadata as Record<string,unknown>;return {data:{id:f.connection.id},error:null};}
   return {data:table==='properties'?{id:f.property,account_id:f.owner,name:'Fixture'}:{id:'owner-setup',metadata:{accountId:f.owner}},error:null};
  },
  then:(r:(v:unknown)=>unknown)=>{if(patch){if('provider_account_ref' in patch)f.connection.providerAccountRef=String(patch.provider_account_ref);if(patch.metadata)f.connection.metadata=patch.metadata as Record<string,unknown>;}
   return Promise.resolve(r({data:table==='booking_property_setup_profiles'?[{id:f.setup,owner_setup_id:'owner-setup',metadata:{accountId:f.owner}}]:[],error:null}));}};
 return q;
}}}));
import {selectedImportSources,runReviewedRentalImport,hasReviewedRentalImports} from '../reviewed-import';
import {EMPTY_CONNECTION} from '../model';
const draft=()=>({...EMPTY_CONNECTION,...f.draft});
const snapshot={format:'asi-normalized-export-v1',source:'avito',providerAccountRef:'provider-owner',
 objects:[{externalObjectId:'listing-1',status:'active'}],bookings:[],
 calendar:[{externalObjectId:'listing-1',date:'2026-12-10',availabilityStatus:'available'}],
 pricing:[{externalObjectId:'listing-1',date:'2026-12-10',priceMinor:450000,currency:'RUB'}]};
const input={propertyId:'property-A',source:'avito',providerAccountRef:'provider-owner',externalObjectId:'listing-1',snapshot};
beforeEach(()=>{
 f.draft={step:3,manager:'bnovo',channels:['avito','sutochno','direct']};
 Object.assign(f.connection,{providerAccountRef:null,metadata:{accountId:f.owner,cm02SourceId:'avito'},lastSuccessAt:null});
 f.init.mockReset().mockResolvedValue(f.connection);f.scope.mockReset().mockResolvedValue({accountId:f.owner,propertyId:f.property,propertySetupId:f.setup});
 f.run.mockReset().mockResolvedValue({status:'completed',counters:{objects:1,calendarDays:1,prices:1},run:{id:'run-1'}});
 f.list.mockReset().mockResolvedValue([f.connection]);f.listRuns.mockReset().mockResolvedValue([{id:'run-1',status:'completed',importedObjectsCount:1,importedCalendarDaysCount:1,importedPricesCount:1,warnings:[],errors:[]}]);
 f.conflicts.mockReset().mockResolvedValue([]);
});
describe('LAUNCH-01 selected source and reviewed import boundary',()=>{
 it('includes all five OTA and each transitional manager, no direct OTA quota',()=>{
   for(const manager of ['bnovo','realtycalendar','travelline'])
     expect(selectedImportSources({...EMPTY_CONNECTION,manager,channels:['avito','sutochno','yandex_travel','ostrovok','ozon_travel','direct']})).toEqual(['avito','sutochno','yandex_travel','ostrovok','ozon_travel',manager]);
   expect(()=>selectedImportSources({...EMPTY_CONNECTION,manager:'other',channels:['direct']})).toThrow('unsupported_source');
 });
 it('validates reviewed mapping and runs only existing scoped normalized Live Core',async()=>{
   const result=await runReviewedRentalImport(input);expect(result.status).toBe('completed');
   expect(f.run).toHaveBeenCalledWith({connectionId:'connection-A',providerImport:{config:{
     source:'avito',accountId:f.owner,connectionId:'connection-A',providerAccountRef:'provider-owner',
     mappings:[{externalObjectId:'listing-1',propertySetupId:f.setup}],access:{kind:'normalized_export'}},snapshot}});
   expect(f.connection.metadata.cm02ReviewedRunId).toBe('run-1');
 });
 it('rejects unselected source, malformed file and foreign scope before import',async()=>{
   await expect(runReviewedRentalImport({...input,source:'ozon_travel'})).rejects.toThrow('source_not_selected');
   await expect(runReviewedRentalImport({...input,snapshot:{...snapshot,providerAccountRef:'foreign'}})).rejects.toThrow('account_scope_mismatch');
   f.scope.mockResolvedValue({accountId:'foreign',propertyId:f.property,propertySetupId:f.setup});
   await expect(runReviewedRentalImport(input)).rejects.toThrow('account_scope_mismatch');expect(f.run).not.toHaveBeenCalled();
 });
 it('requires actual current reviewed run, every selected source and complete sections',async()=>{
   await runReviewedRentalImport(input);f.connection.lastSuccessAt='2026-12-06T10:00:00Z';
   expect(await hasReviewedRentalImports(f.owner,f.property,draft())).toBe(false);
   const only={...EMPTY_CONNECTION,step:3,manager:'none_yet',channels:['avito']};
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(true);
   f.listRuns.mockResolvedValue([{id:'other-run',status:'completed',importedObjectsCount:1,importedCalendarDaysCount:1,importedPricesCount:1,warnings:[],errors:[]}]);
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
   f.listRuns.mockResolvedValue([{id:'run-1',status:'completed',importedObjectsCount:1,importedCalendarDaysCount:1,importedPricesCount:0,warnings:[],errors:[]}]);
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
 });
 it('keeps exact initial evidence across a compatible refresh and rejects changed provenance',async()=>{
   await runReviewedRentalImport(input);
   f.connection.lastSuccessAt='2026-12-06T10:00:00Z';
   f.connection.metadata.cm02OfflineInitial={scope:'scope-a',revision:1};
   const only={...EMPTY_CONNECTION,step:3,manager:'none_yet',channels:['avito']};
   const initial={id:'run-1',importType:'initial_sync',status:'completed',importedObjectsCount:1,
     importedCalendarDaysCount:1,importedPricesCount:1,warnings:[],errors:[]};
   const refresh={id:'run-2',importType:'incremental_sync',status:'completed',
     warnings:[],errors:[],metadata:{offlineRevisionScope:'scope-a'}};
   f.listRuns.mockImplementation(async (_id,type)=>type==='initial_sync'?[initial]:[refresh,initial]);
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(true);
   refresh.metadata.offlineRevisionScope='scope-b';
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
   refresh.metadata.offlineRevisionScope='scope-a';
   refresh.status='failed';
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
   refresh.status='completed';
   f.conflicts.mockResolvedValueOnce([{type:'availability_conflict'}]);
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
   f.connection.metadata.cm02ExternalObjectId='listing-2';
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
   f.connection.metadata.cm02ExternalObjectId='listing-1';
   initial.id='unreviewed-initial';
   expect(await hasReviewedRentalImports(f.owner,f.property,only)).toBe(false);
 });

});
