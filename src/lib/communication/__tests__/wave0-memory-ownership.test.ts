import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/supabase', () => ({ supabase: { from: () => { throw new Error('no live DB'); } } }));
import { resolveGuestMemoryAccountId, loadRelevantGuestMemory, observeResolvedGuestInbound } from '../guest-long-term-memory';

function database(property: unknown, reservation: unknown) {
  const from = vi.fn((table: string) => {
    if (table.startsWith('guest_memory_')) throw new Error('unauthorized memory access');
    return { select: () => ({ eq: () => ({
      maybeSingle: async () => ({ data: table === 'properties' ? property : reservation, error: null }),
    }) }) };
  });
  return { from };
}
describe('canonical guest-memory ownership', () => {
  it.each([
    ['different owners', { account_id: 'A' }, { account_id: 'B', property_id: 'p' }, undefined],
    ['different property', { account_id: 'A' }, { account_id: 'A', property_id: 'other' }, undefined],
    ['forged explicit account', { account_id: 'A' }, { account_id: 'A', property_id: 'p' }, 'B'],
    ['missing property', null, { account_id: 'A', property_id: 'p' }, 'A'],
    ['missing reservation', { account_id: 'A' }, null, 'A'],
    ['malformed owner is not normalized into account A', { account_id: ' A ' }, { account_id: 'A', property_id: 'p' }, 'A'],
    ['oversized owner is not truncated', { account_id: 'A'.repeat(121) }, null, 'A'.repeat(120)],
  ])('%s makes zero memory calls', async (_label, property, reservation, accountId) => {
    const db = database(property, reservation);
    const scope = { propertyId: 'p', reservationId: 'r', accountId, db };
    expect(await resolveGuestMemoryAccountId(scope)).toBeNull();
    expect(await loadRelevantGuestMemory({ ...scope, guestId: 'shared', requestText: 'quiet room' })).toBeNull();
    const result = await observeResolvedGuestInbound({
      ...scope, guestId: 'shared', senderIdentity: 'guest', messageText: 'I prefer a quiet room',
      language: 'en', transport: 'telegram',
    });
    expect(result.observed).toBe(false);
    expect(db.from.mock.calls.every(([table]) => !table.startsWith('guest_memory_'))).toBe(true);
  });
  it('rejects account-only assertion for both reads and observations',async()=>{const db=database(null,null);const scope={accountId:'A',guestId:'guest',db};expect(await loadRelevantGuestMemory({...scope,requestText:'parking'})).toBeNull();expect((await observeResolvedGuestInbound({...scope,senderIdentity:'guest',messageText:'I always need parking',language:'en',transport:'telegram'})).observed).toBe(false);expect(db.from).not.toHaveBeenCalled();});
  it('accepts consistent canonical evidence', async () => {
    const db = database({ account_id: 'A' }, { account_id: 'A', property_id: 'p' });
    expect(await resolveGuestMemoryAccountId({ db, accountId: 'A', propertyId: 'p', reservationId: 'r' })).toBe('A');
  });
  it('does not infer ownership from guest-controlled metadata', async () => {
    const db = database(null, null);
    expect(await resolveGuestMemoryAccountId({ db, ...{ source: { account_id: 'B' }, guestId: 'B' } })).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('typed Telegram reservation identity', () => {
  function dbFor(sourceGuest='guest', recordAccount='A', duplicate=false) {
    const tables:Record<string,Array<Record<string,string>>> = {
      properties:[{id:'p',account_id:'A'}],
      tg_guest_reservations:[{id:'tg-res',property_id:'p',guest_id:sourceGuest}],
      booking_ops_records:[{id:'generated-record',booking_id:'tg-res',property_id:'p',account_id:recordAccount}],
    };
    if(duplicate)tables.booking_ops_records.push({...tables.booking_ops_records[0],id:'another-record'});
    return {from:vi.fn((table:string)=>{
      let rows=tables[table]??[];
      const q={select:()=>q,eq:(key:string,value:string)=>{rows=rows.filter(r=>r[key]===value);return q;},
        maybeSingle:async()=>({data:rows.length===1?rows[0]:null,error:rows.length>1?{message:'ambiguous'}:null})};
      return q;
    })};
  }
  const scope={accountId:'A',guestId:'guest',propertyId:'p',reservationId:'tg-res',reservationSource:'telegram' as const};
  it('resolves source reservation via booking_id, not generated id',async()=>{
    expect(await resolveGuestMemoryAccountId({...scope,db:dbFor()})).toBe('A');
    expect(await resolveGuestMemoryAccountId({...scope,reservationSource:undefined,db:dbFor()})).toBeNull();
  });
  it.each([['wrong-guest','A',false],['guest','B',false],['guest','A',true]] as const)('rejects conflicting or ambiguous source (%s,%s,%s)',async(guest,account,duplicate)=>{
    expect(await resolveGuestMemoryAccountId({...scope,db:dbFor(guest,account,duplicate)})).toBeNull();
  });
  it('requires explicit account and guest on source lookup',async()=>{
    expect(await resolveGuestMemoryAccountId({...scope,accountId:undefined,db:dbFor()})).toBeNull();
    expect(await resolveGuestMemoryAccountId({...scope,guestId:undefined,db:dbFor()})).toBeNull();
  });
});
