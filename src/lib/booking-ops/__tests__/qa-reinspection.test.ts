import { it, expect, vi } from 'vitest';
import { initialLifecycleState, reduceLifecycle, type LifecycleState } from '../lifecycle-autopilot';
import { lifecycleProjection } from '../lifecycle-convergence';
import { emitPhysicalLifecycle } from '../lifecycle-entry-adapter';
vi.mock('@/lib/supabase', () => ({supabase:{}}));
vi.mock('../repository', () => ({}));
vi.mock('../lifecycle-autopilot-service', () => ({
  durableEventId: (...parts:string[]) => parts.join('|'), recordAndProcessBookingEvent: (e:unknown) => e,
}));
function scenario() {
  let s = initialLifecycleState(), n=0;
  function act(type:string,payload:Record<string,unknown>={},id=String(++n)) {
    const d=reduceLifecycle(s,{id,type,payload,bookingId:'b',actorType:'operator',correlationId:'r',createdAt:'2027-01-01',source:'qa'});
    s=d.state;
    return d;
  }
  for(const t of ['guest.data_submitted','documents.verified','contract.generated','deposit.confirmed','mvd.not_required','cleaner.task_completed','linen.task_completed','consumables.task_completed']) act(t);
  return {act,get state(){return s;}, key:()=>s.tasks.at(-1)!.key, draft:()=>lifecycleProjection(s,'p').final_checkin_draft_allowed};
}
function repair(){
  const q=scenario(); q.act('damage.reported'); q.act('maintenance.task_completed',{},'fix'); return q;
}
it('accepts original keyless approval only before repair',()=>{
  const q=scenario();expect(q.act('inspection.completed').eventsToEmit).toContain('property.ready');
  q.act('property.ready');expect(q.draft()).toBe(true);
  q.act('damage.reported'); expect(q.draft()).toBe(false);
  q.act('maintenance.task_completed');q.act('inspection.completed');
  expect(q.act('property.ready').eventsToEmit).toEqual([]);expect(q.draft()).toBe(false);
});
it.each([undefined,'b:inspector','other:reinspection:fix:inspector','b:checkout:inspector',''])('blocks stale or missing task %s',taskKey=>{
  const q=repair();expect(q.act('inspection.completed',{taskKey}).eventsToEmit).toEqual([]);
  expect(q.act('property.ready').eventsToEmit).toEqual([]);q.act('checkin.instructions_released');
  expect(q.state.completed).not.toContain('checkin_released');expect(q.draft()).toBe(false);
  expect(q.state.tasks.at(-1)?.status).toBe('pending');
});
it('binds final_approval to the exact task and handles repeated events',async()=>{
  const q=repair();
  const submit=(body:Record<string,unknown>)=>emitPhysicalLifecycle({bookingId:'b',action:'final_approval',body}) as Promise<unknown> as Promise<{id:string;type:string;payload:Record<string,unknown>}>;
  const old=await submit({}), now=await submit({taskKey:q.key()});
  expect(old.id).not.toEqual(now.id); expect(q.act(old.type,old.payload,old.id).eventsToEmit).toEqual([]);
  expect(q.act(now.type,now.payload,now.id).eventsToEmit).toEqual(['property.ready']);
  expect(q.act(now.type,now.payload,now.id).duplicate).toBe(true);
  expect(q.act('property.ready').eventsToEmit).toEqual(['checkin.instructions_requested']);
  expect(q.act('property.ready').eventsToEmit).toEqual([]);expect(q.draft()).toBe(true);
  expect(q.act('maintenance.task_completed',{},'fix').duplicate).toBe(true);expect(q.state.tasks).toHaveLength(6);
});
it('cannot reuse yesterday’s ready snapshot with an open inspection',()=>{
  const q=repair();const s:LifecycleState={...q.state,completed:['property_ready'],readiness:'ready',inspectionRequired:false};
  expect(lifecycleProjection(s,'p').final_checkin_draft_allowed).toBe(false);
});
it('rejects a cancelled inspection even if previously ready',()=>{
  const q=repair();q.state.tasks.at(-1)!.status='cancelled';
  q.act('inspection.completed',{taskKey:q.key()});q.act('property.ready');expect(q.draft()).toBe(false);
});
it('tracks successive repairs and refuses an earlier ticket or inspection',()=>{
  const q=repair();const prior=q.key();q.act('damage.reported',{ticketId:'new'});
  expect(q.act('maintenance.task_completed',{ticketId:'old'}).tasksToCreate).toHaveLength(0);
  q.act('maintenance.task_completed',{ticketId:'new'});
  expect(q.key()).not.toBe(prior);expect(q.act('inspection.completed',{taskKey:prior}).eventsToEmit).toEqual([]);
  expect(q.act('inspection.completed',{taskKey:q.key()}).eventsToEmit).toContain('property.ready');
});
it('two concurrent tickets require both completions',()=>{
  const q=scenario();for(const ticketId of ['a','b']) q.act('damage.reported',{ticketId});
  expect(q.act('maintenance.task_completed',{ticketId:'a'}).tasksToCreate).toHaveLength(0);
  expect(q.act('maintenance.task_completed',{ticketId:'a'}).tasksToCreate).toHaveLength(0);
  expect(q.act('maintenance.task_completed',{ticketId:'b'}).tasksToCreate).toHaveLength(1);
});
it('a second legal event never resurrects the cancelled inspection',()=>{
  const q=repair();const key=q.key();
  expect(q.act('documents.verified').tasksToCreate).toHaveLength(0);
  expect(q.key()).toBe(key);
  expect(q.act('inspection.completed',{taskKey:key}).eventsToEmit).toContain('property.ready');
});
