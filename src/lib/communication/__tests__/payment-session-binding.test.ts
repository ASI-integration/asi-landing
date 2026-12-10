import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({row:{} as Record<string,unknown>,beforeWrite:undefined as undefined|(()=>void),writes:0}));
vi.mock('@/lib/supabase',()=>({supabase:{from:()=>{
 const filters:[string,unknown][]=[];let patch:Record<string,unknown>|undefined;
 const execute=()=>{if(patch){m.beforeWrite?.();if(filters.every(([k,v])=>m.row[k]===v)){m.row={...m.row,...patch};m.writes++;}else return {data:null,error:null};}
 return {data:filters.filter(([k])=>k!=='status_updated_at'&&k!=='status').every(([k,v])=>m.row[k]===v)?{...m.row}:null,error:null};};
 const q={select:()=>q,eq:(k:string,v:unknown)=>{filters.push([k,v]);return q;},update:(v:Record<string,unknown>)=>{patch=v;return q;},single:async()=>execute(),maybeSingle:async()=>execute(),then:(resolve:(v:unknown)=>void)=>Promise.resolve(execute()).then(resolve)};
 return q;
}}}));
import {persistPaymentSessionStatus,transitionSessionStatus,SessionStatus} from '../session-status';
beforeEach(()=>{vi.stubEnv('TELEGRAM_DRY_RUN','0');m.row={chat_id:9921,status:'payment_pending',payment_attempt_id:'new-payment',status_updated_at:'2026-12-09T08:00:00Z'};m.writes=0;m.beforeWrite=undefined;});
afterEach(()=>vi.unstubAllEnvs());
describe('payment session binding',()=>{
 it('rejects late webhook from previous payment',async()=>{await expect(persistPaymentSessionStatus(9921,SessionStatus.Paid,'old-payment')).rejects.toThrow();expect(m.writes).toBe(0);expect(m.row.status).toBe('payment_pending');});
 it('rejects legacy pending session without exact payment binding',async()=>{m.row.payment_attempt_id=null;await expect(persistPaymentSessionStatus(9921,SessionStatus.Paid,'old-payment')).rejects.toThrow();expect(m.writes).toBe(0);});
 it('cannot update a replacement payment that starts between read and write',async()=>{m.beforeWrite=()=>{m.row.payment_attempt_id='replacement';};await expect(persistPaymentSessionStatus(9921,SessionStatus.Paid,'new-payment')).rejects.toThrow();expect(m.writes).toBe(0);expect(m.row.status).toBe('payment_pending');});
 it('allows the exact payment and same-status retry only once',async()=>{await persistPaymentSessionStatus(9921,SessionStatus.Paid,'new-payment');await persistPaymentSessionStatus(9921,SessionStatus.Paid,'new-payment');expect(m.writes).toBe(1);expect(m.row.status).toBe('paid');});
 it('binds an active checkout before returning success',async()=>{m.row.status='active';await transitionSessionStatus(9921,SessionStatus.PaymentPending,{paymentId:'next-payment'});expect(m.row).toMatchObject({status:'payment_pending',payment_attempt_id:'next-payment'});});
});
