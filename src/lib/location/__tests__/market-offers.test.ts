import {describe,it,expect} from 'vitest';
import {validateOfferSnapshot,summarizeLocalOffers,SUTOCHNO_FEED_URL,type OfferSnapshot,type MarketQuery,type OfferRow} from '../market-offers';
const now=Date.parse('2026-12-08T17:00:00Z');
const rows:OfferRow[]=[1000,2000,3000,4000,5000].map(p=>[59.94,30.32,p,'flat',1]);
rows.push([59.94,30.32,100000,'house',1],[59.94,30.32,90000,'flat',2],[60.1,30.32,80000,'flat',1]);
const base:OfferSnapshot={schema:'asi-sutochno-offer-snapshot-v1',sourceUrl:SUTOCHNO_FEED_URL,generationAt:'2026-12-07T03:03:36Z',coverage:'complete_feed',sourceVerification:'verified_full_http',inputBytes:12345,observedAt:'2026-12-08T10:00:00Z',recordsRead:8,skipped:0,conflictingIds:0,rows};
const q:MarketQuery={lat:59.94,lon:30.32,radiusKm:1,category:'flat',rooms:1};
describe('local asking-price evidence',()=>{
 it('rejects partial, stale, future and malformed snapshots',()=>{expect(validateOfferSnapshot(base,now)).not.toBeNull();for(const x of [{...base,coverage:'partial'},{...base,sourceVerification:'offline_only'},{...base,generationAt:'2026-11-01T00:00:00Z'},{...base,generationAt:'2026-12-09T00:00:00Z'},{...base,rows:[[59.94,30.32,-1,'flat',1]]}])expect(validateOfferSnapshot(x,now)).toBeNull();});
 it('selects by actual radius, comparable type and rooms; no invented ADR or RevPAR',()=>expect(summarizeLocalOffers(base,q,now)).toMatchObject({status:'available',offerCount:5,priceWindow:{p25Rub:2000,medianRub:3000,p75Rub:4000},occupancyPct:null,adrRub:null,revparRub:null}));
 it('suppresses price window for small sample',()=>expect(summarizeLocalOffers(base,{...q,rooms:2},now)).toMatchObject({status:'limited_sample',offerCount:1,priceWindow:null}));
 it('fails closed on expired cache and invalid request',()=>{expect(summarizeLocalOffers(base,q,now+4*86400000)).toBeNull();expect(summarizeLocalOffers(base,{...q,radiusKm:100 as 10},now)).toBeNull();});
 it('does not expose raw listing rows',()=>{const r=summarizeLocalOffers(base,q,now)!;expect(r).not.toHaveProperty('rows');expect(r).not.toHaveProperty('listings');});
});
