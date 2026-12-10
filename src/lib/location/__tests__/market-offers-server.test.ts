import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {mkdtemp,writeFile,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {getLocalMarketOffers} from '../market-offers-server';
import {SUTOCHNO_FEED_URL,type OfferSnapshot,type MarketQuery} from '../market-offers';
const q:MarketQuery={lat:59.94,lon:30.32,radiusKm:1,category:'flat',rooms:1};
describe('trusted local offer snapshot boundary',()=>{
 it('fails closed without configuration and on partial snapshots, refreshes atomic replacements',async()=>{
   const folder=await mkdtemp(join(tmpdir(),'asi-offers-')),file=join(folder,'offers.json'),approval=join(folder,'approval.json');
   try{
    vi.stubEnv('ASI_LOCATION_SUTOCHNO_SNAPSHOT_FILE','');expect(await getLocalMarketOffers(q)).toBeNull();
    vi.stubEnv('ASI_LOCATION_SUTOCHNO_SNAPSHOT_FILE',file);
    vi.stubEnv('ASI_LOCATION_SUTOCHNO_APPROVAL_FILE',approval);
    expect(await getLocalMarketOffers(q)).toBeNull();
    const permit={schema:'asi-market-source-approval-v1',status:'approved',sourceUrl:SUTOCHNO_FEED_URL,scope:'daily_fetch_and_aggregate_commercial_analytics',providerPermissionRef:'TEST_FIXTURE_NOT_REAL_PERMISSION',approvedAt:new Date(Date.now()-10000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()};
    await writeFile(approval,JSON.stringify(permit),{mode:0o600});
    const now=new Date().toISOString();
    const snapshot:OfferSnapshot={schema:'asi-sutochno-offer-snapshot-v1',sourceUrl:SUTOCHNO_FEED_URL,generationAt:now,observedAt:now,coverage:'complete_feed',sourceVerification:'verified_full_http',inputBytes:1234,recordsRead:5,skipped:0,conflictingIds:0,rows:[2000,3000,4000,5000,6000].map(p=>[59.94,30.32,p,'flat',1])};
    await writeFile(file,JSON.stringify({...snapshot,coverage:'unverified_input'}));expect(await getLocalMarketOffers(q)).toBeNull();
    await writeFile(file+'.tmp',JSON.stringify(snapshot));await rename(file+'.tmp',file);
    expect(await getLocalMarketOffers(q)).toMatchObject({offerCount:5,priceWindow:{medianRub:4000},occupancyPct:null});
    await writeFile(approval,JSON.stringify({...permit,status:'revoked'}));
    expect(await getLocalMarketOffers(q)).toBeNull();
    await writeFile(approval,JSON.stringify({...permit,expiresAt:new Date(Date.now()-1000).toISOString()}));
    expect(await getLocalMarketOffers(q)).toBeNull();
    await writeFile(approval,JSON.stringify(permit));
    expect(await getLocalMarketOffers(q)).toMatchObject({offerCount:5});
    await writeFile(file+'.tmp',JSON.stringify({...snapshot,generationAt:'2020-01-01T00:00:00Z'}));await rename(file+'.tmp',file);
    expect(await getLocalMarketOffers(q)).toBeNull();
   }finally{vi.unstubAllEnvs();await rm(folder,{recursive:true,force:true});}
 });
});
