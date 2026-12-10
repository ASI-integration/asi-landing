import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {readFileSync} from 'node:fs';
import {describe,it,expect} from 'vitest';
import {dispatchPaymentUnderLock} from '../db';
import type {PaymentRequest} from '../types';
const socket=process.env.ASI_DISPOSABLE_PG_SOCKET;
const enabled=Boolean(socket);
describe('durable payment claim on isolated PostgreSQL',()=>{
 it('requires disposable DB when requested',()=>expect(process.env.ASI_REQUIRE_DISPOSABLE_PG!=='1'||enabled).toBe(true));
 it.skipIf(!enabled)('serializes competing inserts before any provider I/O',async()=>{
 const database=process.env.ASI_PAYMENT_CLAIM_FIXTURE_DB??'asi_payment_claim_test';
 expect(database).toMatch(/^asi_payment_claim_(?:test|round[0-9]+)$/);
 const config={host:socket,port:Number(process.env.ASI_DISPOSABLE_PG_PORT),database};
 const a=new Client(config),b=new Client(config);await a.connect();await b.connect();
 try{
 expect((await a.query('SELECT current_database() AS name')).rows[0].name).toBe(database);
 expect((await a.query("SELECT to_regclass('public.operational_payments') AS t")).rows[0].t).toBeNull();
 await a.query(readFileSync('supabase/migrations/20260323000002_operational_payments_table.sql','utf8'));
 const sql=readFileSync('supabase/migrations/20261209100000_comm_voice_guest_binding.sql','utf8').split('-- BEGIN OPERATIONAL PAYMENT CLAIM\n')[1]?.split('-- END OPERATIONAL PAYMENT CLAIM')[0];expect(sql).toBeTruthy();await a.query(sql!);
 const insert=(c:Client,id:string,chat:string,reservation:string)=>c.query(`INSERT INTO public.operational_payments(id,provider,chat_id,reservation_id,property_id,amount,currency,status,created_at,updated_at) VALUES($1,'stripe',$2,$3,'p',100,'USD','pending',now(),now()) RETURNING id`,[id,chat,reservation]);
 await a.query('BEGIN');await insert(a,'one','chat','reservation');
 const competing=insert(b,'two','chat','reservation').then(()=>null,e=>e.code);
 await a.query('COMMIT');expect(await competing).toBe('23505');
 await expect(insert(b,'three','other-chat','reservation')).rejects.toMatchObject({code:'23505'});
 await expect(insert(b,'four','chat','another-reservation')).rejects.toMatchObject({code:'23505'});
 expect((await a.query('SELECT id FROM public.operational_payments')).rows).toEqual([{id:'one'}]);
 await a.query("UPDATE public.operational_payments SET status='paid' WHERE id='one'");
 expect((await insert(b,'next','chat','reservation')).rows).toEqual([{id:'next'}]);
 const pending=async(c:Client,id:string,key:string)=>c.query(`INSERT INTO public.operational_payments(id,provider,provider_idempotency_key,request_key,amount,currency,status,created_at,updated_at) VALUES($1,'stripe',$1,$2,100,'USD','PENDING_PROVIDER',now(),now()) RETURNING id`,[id,key]);
 await a.query('BEGIN');await pending(a,'claim-one','legacy-key');
 const competingLegacy=pending(b,'claim-two','legacy-key').then(()=>null,e=>e.code);
 await a.query('COMMIT');expect(await competingLegacy).toBe('23505');
 expect((await a.query("SELECT id,provider_idempotency_key,status FROM public.operational_payments WHERE request_key='legacy-key'")).rows).toEqual([{id:'claim-one',provider_idempotency_key:'claim-one',status:'PENDING_PROVIDER'}]);
 await expect(a.query("UPDATE public.operational_payments SET provider_transaction_id='bad' WHERE id='claim-one'")).rejects.toMatchObject({code:'23514'});
 await a.query("UPDATE public.operational_payments SET provider_transaction_id='recovered',status='pending' WHERE id='claim-one' AND status='PENDING_PROVIDER'");
 await expect(pending(b,'claim-three','legacy-key')).rejects.toMatchObject({code:'23505'});
 expect((await a.query("SELECT provider_transaction_id,status FROM public.operational_payments WHERE id='claim-one'")).rows).toEqual([{provider_transaction_id:'recovered',status:'pending'}]);

 const local='pay_fixture_terminal';
 await a.query("INSERT INTO public.operational_payments(id,provider,provider_idempotency_key,provider_merchant_ref,amount,currency,status,created_at,updated_at) VALUES($1,'yookassa',$1,'shop-fixture',5000,'RUB','PENDING_PROVIDER',now(),now())",[local]);
 const settle=(c:Client,status='paid',shop='shop-fixture')=>c.query('SELECT public.booking_settle_verified_yookassa_v1($1,$2,$3,$4,$5,$6) AS row',['yk-fixture',5000,'RUB',status,local,shop]).then(r=>r.rows[0].row);
 await expect(settle(b,'paid','other-shop')).rejects.toThrow('payment_merchant_binding_mismatch');
 const legacy=randomUUID();await a.query("INSERT INTO public.operational_payments(id,provider,provider_transaction_id,amount,currency,status,created_at,updated_at) VALUES($1,'yookassa','yk-legacy-no-merchant',5000,'RUB','pending',now(),now())",[legacy]);
 await expect(b.query("SELECT public.booking_settle_verified_yookassa_v1('yk-legacy-no-merchant',5000,'RUB','paid',NULL,'shop-fixture')")).rejects.toThrow('payment_merchant_binding_mismatch');
 expect((await a.query('SELECT status FROM public.operational_payments WHERE id=$1',[legacy])).rows[0].status).toBe('pending');

 await expect(a.query('UPDATE public.operational_payments SET provider_merchant_ref=$2 WHERE id=$1',[local,'other-shop'])).rejects.toThrow('payment_merchant_binding_immutable');
 await a.query('BEGIN');const result=await settle(a);expect(result).toMatchObject({id:local,status:'paid',provider_transaction_id:'yk-fixture',payment_url:null});
 const otherResult=settle(b);await a.query('COMMIT');expect(await otherResult).toEqual(result);
 // Simulate lost committed response: another independent connection retries.
 expect(await settle(b)).toEqual(result);
 await expect(settle(b,'cancelled')).rejects.toThrow('verified_payment_status_conflict');
 expect((await a.query('SELECT status,provider_transaction_id,payment_url FROM public.operational_payments WHERE id=$1',[local])).rows[0]).toEqual({status:'paid',provider_transaction_id:'yk-fixture',payment_url:null});
 console.log('ASI_PAYMENT_TERMINAL_RECOVERY_PG concurrent=PASS lost_response_retry=PASS conflict_denied=PASS');
 const dispatchId='pay_advisory_fixture';const timestamp=new Date();
 await a.query("INSERT INTO public.operational_payments(id,provider,provider_idempotency_key,provider_merchant_ref,amount,currency,status,created_at,updated_at) VALUES($1,'yookassa',$1,'shop-fixture',5000,'RUB','PENDING_PROVIDER',$2,$2)",[dispatchId,timestamp]);
 const expected:PaymentRequest={id:dispatchId,provider:'yookassa',providerTransactionId:null,providerIdempotencyKey:dispatchId,providerMerchantRef:'shop-fixture',amount:5000,currency:'RUB',status:'PENDING_PROVIDER',createdAt:timestamp,updatedAt:timestamp};
 let calls=0;let enter!:()=>void;let release!:()=>void;const entered=new Promise<void>(r=>{enter=r;});const barrier=new Promise<void>(r=>{release=r;});
 const first=dispatchPaymentUnderLock(a,expected,async()=>{calls++;enter();await barrier;return {transactionId:'yk-advisory',status:'paid'};});await entered;
 const second=dispatchPaymentUnderLock(b,expected,async()=>{calls++;throw Error('duplicate_http');});
 await new Promise(r=>setTimeout(r,50));expect(calls).toBe(1);release();
 const [one,two]=await Promise.all([first,second]);expect(one).toEqual(two);expect(one.status).toBe('paid');expect(calls).toBe(1);
 console.log('ASI_PAYMENT_ADVISORY_XACT concurrent_http=1 durable_readback=PASS');


 }finally{await a.query('ROLLBACK').catch(()=>undefined);await a.end();await b.end();}
 },30000);
});
