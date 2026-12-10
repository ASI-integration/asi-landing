import {describe,it,expect,beforeEach} from 'vitest';
import {withVerifiedGuestMemory} from '../reliability';
import {getContext,updateContext,clearContext} from '../memory';
import {loadAutonomousSession,patchAutonomousSessionCollectedData,__resetAutonomousSessionStoreForTests} from '../conversation-session-store';
const chat=42;
const a={accountId:'A',guestId:'guest',propertyId:'p',reservationId:'r',channel:'telegram' as const,authenticatedExternalRef:String(chat)};
const b={...a,accountId:'B'};
function save(value:string){updateContext(chat,{guestName:value});patchAutonomousSessionCollectedData({chatId:chat,channel:'telegram',set:{guest_name:value}});}
function read(){return [getContext(chat).guestName,loadAutonomousSession(chat)?.collected_data.guest_name];}
beforeEach(()=>{clearContext(chat);__resetAutonomousSessionStoreForTests();});
describe('protected legacy state stores',()=>{
 it('isolates two accounts, different stays and legacy memory while preserving real chat ID',async()=>{
   save('legacy');
   await withVerifiedGuestMemory(a,async()=>{expect(read()).toEqual([undefined,undefined]);save('A');expect(loadAutonomousSession(chat)?.chat_id).toBe(chat);});
   await withVerifiedGuestMemory(b,async()=>{expect(read()).toEqual([undefined,undefined]);save('B');});
   await withVerifiedGuestMemory({...a,reservationId:'other'},async()=>expect(read()).toEqual([undefined,undefined]));
   await withVerifiedGuestMemory(a,async()=>expect(read()).toEqual(['A','A']));
   await withVerifiedGuestMemory(b,async()=>expect(read()).toEqual(['B','B']));
   expect(read()).toEqual(['legacy','legacy']);
 });
 it('keeps interleaved async turns separate even with the same Telegram actor',async()=>{
   let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
   let written!:()=>void;const started=new Promise<void>(r=>{written=r;});
   const first=withVerifiedGuestMemory(a,async()=>{save('A-new');written();await gate;expect(read()).toEqual(['A-new','A-new']);});
   await started;
   await withVerifiedGuestMemory(b,async()=>{save('B-new');expect(read()).toEqual(['B-new','B-new']);release();});
   await first;
 });
 it('rejects accesses to another chat and nested scope switches',async()=>{
   await withVerifiedGuestMemory(a,async()=>{
     expect(()=>getContext(43)).toThrow('guest_memory_scope_denied');
     expect(()=>loadAutonomousSession(43)).toThrow('guest_memory_scope_denied');
     expect(()=>patchAutonomousSessionCollectedData({chatId:43,channel:'telegram',set:{x:'private'}})).toThrow();
     await expect(withVerifiedGuestMemory(b,async()=>{})).rejects.toThrow('invalid_guest_memory_scope');
   });
 });
 it('rejects work inherited after the protected turn has ended',async()=>{
   let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
   let late!:Promise<void>;
   await withVerifiedGuestMemory(a,async()=>{late=gate.then(()=>{expect(()=>read()).toThrow('guest_memory_scope_denied');});});
   release();await late;
 });
});
