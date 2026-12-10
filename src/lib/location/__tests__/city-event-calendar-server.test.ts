import {describe,it,expect,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {createCommitteeCalendarLoader} from '../data-sources/city-event-calendar-server';
import {SPB_COMMITTEE_URL} from '../data-sources/city-event-calendar';
const html='<div id="events_list"><a href="/event/committee/../example-forum/" class="item block-ajax-item sight_block"><div class="item__date"><span>10.12.2026 - 12.12.2026</span></div><span class="item__title">Форум</span><span class="item__subtitle">Площадка</span></a></div>';
const page=()=>new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}});
describe('bounded city calendar loader',()=>{
 it('coalesces requests and caches normalized facts for six hours',async()=>{let now=Date.parse('2026-12-08T17:10:43Z');const f=vi.fn(async()=>page());const load=createCommitteeCalendarLoader(f as typeof fetch,()=>now);const [a,b]=await Promise.all([load(),load()]);expect(a).toEqual(b);expect(a.status).toBe('partial');expect(f).toHaveBeenCalledTimes(1);expect(f).toHaveBeenCalledWith(SPB_COMMITTEE_URL,expect.objectContaining({redirect:'error',cache:'no-store'}));now+=6*3600000-1;await load();expect(f).toHaveBeenCalledTimes(1);now+=2;await load();expect(f).toHaveBeenCalledTimes(2);});
 it('does not retry or publish invented empty facts on a provider failure',async()=>{let now=0;const f=vi.fn(async()=>new Response('',{status:403}));const load=createCommitteeCalendarLoader(f as typeof fetch,()=>now);expect(await load()).toMatchObject({status:'unavailable',events:[]});await load();expect(f).toHaveBeenCalledTimes(1);now=15*60000;await load();expect(f).toHaveBeenCalledTimes(2);});
 it('rejects oversized or wrong-type bodies',async()=>{for(const res of [new Response('x'.repeat(1500001),{headers:{'content-type':'text/html'}}),new Response(html,{headers:{'content-type':'application/json'}})]){const f=vi.fn(async()=>res);expect((await createCommitteeCalendarLoader(f as typeof fetch)()).status).toBe('unavailable');}});
});
