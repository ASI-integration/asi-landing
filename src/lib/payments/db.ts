import { PaymentRequest, PaymentStatus } from './types';
import { getPaymentsSupabase } from './supabase';
import {Client} from 'pg';
import type {RecoveredProviderPayment} from './types';

/**
 * Payment store with two layers:
 *   1. In-memory Maps (byId, byProviderTxId) — fast path, always consistent within a process
 *   2. Supabase `operational_payments` table — persistent across restarts (best-effort)
 *
 * Supabase writes are awaited but best-effort: failures are logged without losing the
 * process-local record. Reads warm the in-memory cache after a process restart.
 *
 * Schema required (run once):
 *   create table operational_payments (
 *     id text primary key,
 *     provider text not null,
 *     provider_transaction_id text,
 *     chat_id text,
 *     reservation_id text,
 *     property_id text,
 *     guest_id text,
 *     service_type text,
 *     amount numeric not null,
 *     currency text not null,
 *     status text not null,
 *     payment_url text,
 *     expires_at timestamptz,
 *     created_at timestamptz not null,
 *     updated_at timestamptz not null
 *   );
 *   create index on operational_payments (provider_transaction_id);
 */

const byId = new Map<string, PaymentRequest>();
const byProviderTxId = new Map<string, string>(); // providerTxId → internal id

type OperationalPaymentRow = {
  id: string;
  provider: PaymentRequest['provider'];
  provider_transaction_id: string | null;
  chat_id: string | null;
  reservation_id: string | null;
  property_id: string | null;
  listing_id?: string | null;
  request_key?: string | null;
  provider_idempotency_key?: string | null;
  provider_merchant_ref?: string | null;
  provider_retry_until?: string | null;
  provider_description?: string | null;
  guest_id: string | null;
  service_type: string | null;
  amount: number | string;
  currency: string;
  status: PaymentRequest['status'];
  payment_url: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
};

function paymentFromRow(data: OperationalPaymentRow): PaymentRequest {
  return {
    id: data.id,
    provider: data.provider,
    providerTransactionId: data.provider_transaction_id ?? null,
    chatId: data.chat_id ?? undefined,
    reservationId: data.reservation_id ?? undefined,
    propertyId: data.property_id ?? undefined,
    listingId: data.listing_id ?? undefined,
    requestKey: data.request_key ?? undefined,
    providerIdempotencyKey:data.provider_idempotency_key??undefined,
    providerMerchantRef:data.provider_merchant_ref??undefined,
    providerRetryUntil:data.provider_retry_until?new Date(data.provider_retry_until):undefined,
    description:data.provider_description??undefined,
    guestId: data.guest_id ?? undefined,
    serviceType: data.service_type ?? undefined,
    amount: Number(data.amount),
    currency: data.currency,
    status: data.status,
    paymentUrl: data.payment_url ?? undefined,
    expiresAt: data.expires_at ? new Date(data.expires_at) : undefined,
    createdAt: new Date(data.created_at),
    updatedAt: new Date(data.updated_at),
  };
}

function warmPayment(payment: PaymentRequest): PaymentRequest {
  byId.set(payment.id, payment);
  if (payment.providerTransactionId) {
    byProviderTxId.set(payment.providerTransactionId, payment.id);
  }
  return payment;
}

// Claim a durable order BEFORE any network I/O. A unique active-scope
// collision is the only recoverable insert error; unknown outcomes never send.
export async function claimPaymentOrder(payment: PaymentRequest): Promise<{claimed:boolean;payment:PaymentRequest}> {
  const sb=getPaymentsSupabase();
  const active=(x:PaymentRequest)=>x.status==='PENDING_PROVIDER'||x.status==='pending'||x.status==='requires_action';
  const scopes=(x:PaymentRequest)=>Boolean((payment.requestKey&&x.requestKey===payment.requestKey)||(payment.chatId&&x.chatId===payment.chatId)||(payment.reservationId&&payment.propertyId&&x.reservationId===payment.reservationId&&x.propertyId===payment.propertyId));
  if(!sb){
    if(process.env.NODE_ENV!=='test')throw Error('payment_store_unavailable');
    const matches=[...byId.values()].filter(x=>(active(x)||Boolean(payment.requestKey&&x.requestKey===payment.requestKey))&&scopes(x));
    if(matches.length>1)throw Error('active_payment_scope_conflict');
    if(matches[0])return {claimed:false,payment:matches[0]};
    return {claimed:true,payment:warmPayment({...payment})};
  }
  if(!payment.requestKey&&!payment.chatId&&!(payment.reservationId&&payment.propertyId))throw Error('verified_payment_scope_required');
  const row={id:payment.id,provider_idempotency_key:payment.id,provider_merchant_ref:payment.providerMerchantRef??null,provider_retry_until:payment.providerRetryUntil?.toISOString()??null,provider_description:payment.description??null,request_key:payment.requestKey??null,provider:payment.provider,provider_transaction_id:null,chat_id:payment.chatId??null,reservation_id:payment.reservationId??null,property_id:payment.propertyId??null,listing_id:payment.listingId??null,guest_id:payment.guestId??null,service_type:payment.serviceType??null,amount:payment.amount,currency:payment.currency,status:'PENDING_PROVIDER',payment_url:null,expires_at:payment.expiresAt?.toISOString()??null,created_at:payment.createdAt.toISOString(),updated_at:payment.updatedAt.toISOString()};
  const inserted=await sb.from('operational_payments').insert(row).select('*').single();
  if(!inserted.error&&inserted.data?.id===payment.id)return {claimed:true,payment:warmPayment(paymentFromRow(inserted.data as OperationalPaymentRow))};
  if(inserted.error?.code!=='23505')throw Error('payment_claim_unavailable_no_replay');
  const matches=new Map<string,PaymentRequest>();
  const read=async(filters:Record<string,string>,activeOnly=true)=>{
    let q=sb.from('operational_payments').select('*');
    if(activeOnly)q=q.in('status',['PENDING_PROVIDER','pending','requires_action']);
    for(const [k,v] of Object.entries(filters))q=q.eq(k,v);
    const {data,error}=await q.limit(2);
    if(error||!Array.isArray(data))throw Error('payment_claim_lookup_unavailable');
    for(const x of data){const p=paymentFromRow(x as OperationalPaymentRow);matches.set(p.id,p);}
  };
  if(payment.requestKey)await read({request_key:payment.requestKey},false);
  if(payment.chatId)await read({chat_id:payment.chatId});
  if(payment.reservationId&&payment.propertyId)await read({reservation_id:payment.reservationId,property_id:payment.propertyId});
  if(matches.size!==1)throw Error('payment_claim_scope_conflict_no_replay');
  return {claimed:false,payment:[...matches.values()][0]};
}

// The claim remains pending after an ambiguous provider result. Never release
// it or create a second provider checkout merely because persistence failed.
export async function finalizeClaimedPayment(payment:PaymentRequest):Promise<PaymentRequest>{
  const terminal=payment.status==='paid'||payment.status==='cancelled'||payment.status==='expired';
  if((payment.status!=='pending'&&!terminal)||(terminal&&!payment.providerTransactionId))throw Error('payment_finalize_invalid_status');
  const values={provider_transaction_id:payment.providerTransactionId,payment_url:terminal?null:payment.paymentUrl??null,status:payment.status,updated_at:payment.updatedAt.toISOString()};
  const sb=getPaymentsSupabase();
  if(!sb){
    if(process.env.NODE_ENV!=='test')throw Error('payment_store_unavailable');
    const prior=byId.get(payment.id);
    if(prior&&prior.status!=='PENDING_PROVIDER'){
      if(prior.providerTransactionId!==payment.providerTransactionId||prior.provider!==payment.provider||prior.amount!==payment.amount||prior.currency!==payment.currency)throw Error('payment_finalize_unknown_no_replay');
      if(!terminal||prior.status===payment.status)return prior;
      if(prior.status!=='pending'&&prior.status!=='requires_action')throw Error('payment_finalize_status_conflict');
    }
    return warmPayment({...payment,paymentUrl:terminal?undefined:payment.paymentUrl});
  }
  const orders=()=>sb.from('operational_payments');
  const exact=()=>orders().update(values).eq('id',payment.id).eq('provider',payment.provider).eq('amount',payment.amount).eq('currency',payment.currency);
  const first=await exact().eq('status','PENDING_PROVIDER').eq('provider_idempotency_key',payment.id).is('provider_transaction_id',null).select('*').maybeSingle();
  if(first.error)throw Error('payment_finalize_unknown_no_replay');
  if(first.data&&first.data.id===payment.id&&first.data.provider_transaction_id===payment.providerTransactionId)return warmPayment(paymentFromRow(first.data as OperationalPaymentRow));
  if(terminal){
    const next=await exact().eq('provider_transaction_id',payment.providerTransactionId!).in('status',['pending','requires_action']).select('*').maybeSingle();
    if(next.error)throw Error('payment_finalize_unknown_no_replay');
    if(next.data)return warmPayment(paymentFromRow(next.data as OperationalPaymentRow));
  }
  const existing=await orders().select('*').eq('id',payment.id).eq('provider',payment.provider).maybeSingle();
  if(existing.error||!existing.data||existing.data.provider_transaction_id!==payment.providerTransactionId||Number(existing.data.amount)!==payment.amount||existing.data.currency!==payment.currency)throw Error('payment_finalize_unknown_no_replay');
  if(terminal&&existing.data.status!==payment.status)throw Error('payment_finalize_status_conflict');
  return warmPayment(paymentFromRow(existing.data as OperationalPaymentRow));
}

/** Keep a single PostgreSQL transaction pinned from the durable read through
 * provider reconciliation and persistence. A standalone PostgREST RPC cannot
 * hold an xact lock across HTTP. The existing provider key remains necessary
 * for unknown external outcomes (connection loss, process death, etc.). */
export async function dispatchPaymentUnderLock(c:Client,expected:PaymentRequest,
  dispatch:(payment:PaymentRequest,assertConnected:()=>void)=>Promise<RecoveredProviderPayment|null>):Promise<PaymentRequest>{
  let disconnected=false;
  const lost=()=>{disconnected=true;};
  c.on('error',lost);c.on('end',lost);
  const assertConnected=()=>{if(disconnected)throw Error('payment_dispatch_connection_lost');};
  try{
    await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await c.query("SET LOCAL lock_timeout='75s'; SET LOCAL statement_timeout='80s'; SET LOCAL idle_in_transaction_session_timeout='90s'");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('asi-operational-payment:'||$1,0))",[expected.id]);
    const locked=await c.query('SELECT * FROM public.operational_payments WHERE id=$1 AND provider=$2 FOR UPDATE',[expected.id,expected.provider]);
    if(locked.rowCount!==1)throw Error('payment_dispatch_claim_missing');
    const current=paymentFromRow(locked.rows[0] as OperationalPaymentRow);
    if(current.amount!==expected.amount||current.currency!==expected.currency||current.chatId!==expected.chatId||current.reservationId!==expected.reservationId||current.propertyId!==expected.propertyId||current.guestId!==expected.guestId||current.listingId!==expected.listingId||current.serviceType!==expected.serviceType||current.requestKey!==expected.requestKey||current.providerMerchantRef!==expected.providerMerchantRef)throw Error('payment_dispatch_terms_conflict');
    let result=current;
    if(current.status==='PENDING_PROVIDER'){
      if(current.providerIdempotencyKey!==current.id||current.providerTransactionId!==null)throw Error('payment_dispatch_invalid_claim');
      assertConnected();const found=await dispatch(current,assertConnected);assertConnected();
      if(found){
        if(!found.transactionId||!['pending','paid','cancelled','expired'].includes(found.status))throw Error('payment_dispatch_invalid_result');
        const saved=await c.query("UPDATE public.operational_payments SET provider_transaction_id=$2,status=$3,payment_url=$4,updated_at=clock_timestamp() WHERE id=$1 AND status='PENDING_PROVIDER' AND provider_idempotency_key=$1 AND provider_transaction_id IS NULL RETURNING *",[current.id,found.transactionId,found.status,found.status==='pending'?found.paymentUrl??null:null]);
        if(saved.rowCount!==1)throw Error('payment_dispatch_persist_failed');
        result=paymentFromRow(saved.rows[0] as OperationalPaymentRow);
      }
    }
    assertConnected();await c.query('COMMIT');assertConnected();return warmPayment(result);
  }catch(error){try{await c.query('ROLLBACK');}catch{/* connection must be closed by caller */}throw error;}
  finally{c.off('error',lost);c.off('end',lost);}
}

/** Production requires a dedicated, server-only connection to the same payment DB.
 * Staging fallback is explicit; never infer staging from a missing NODE_ENV. */
export function resolveOperationalPaymentPgUrl(env:Record<string,string|undefined>=process.env):string {
 const dedicated=env.ASI_OPERATIONAL_PAYMENT_PG_URL?.trim();
 const nonProd=env.VERCEL_ENV!=='production'&&env.ASI_DEPLOY_ENV!=='production'&&(env.NODE_ENV==='development'||env.ASI_DEPLOY_ENV==='staging');
 const value=dedicated||(nonProd?env.DATABASE_URL?.trim():undefined);
 if(!value)throw Error('payment_dispatch_database_unavailable');
 let parsed:URL;try{parsed=new URL(value);}catch{throw Error('payment_dispatch_database_invalid');}
 if(!['postgres:','postgresql:'].includes(parsed.protocol)||!parsed.hostname||!parsed.username||!parsed.pathname||parsed.pathname==='/')throw Error('payment_dispatch_database_invalid');
 return value;
}

export async function dispatchDurablePayment(expected:PaymentRequest,dispatch:Parameters<typeof dispatchPaymentUnderLock>[2]):Promise<PaymentRequest>{
  // Never fall back to PostgREST or a process-local lock.
  const connectionString=resolveOperationalPaymentPgUrl();
  const c=new Client({connectionString,connectionTimeoutMillis:5000,application_name:'asi-operational-payment'});
  try{await c.connect();const who=await c.query('SELECT current_user::text AS role');if(who.rows[0]?.role!=='service_role')throw Error('payment_dispatch_role_denied');return await dispatchPaymentUnderLock(c,expected,dispatch);}
  finally{await c.end();}
}

async function persistCreate(payment: PaymentRequest): Promise<void> {
  const sb = getPaymentsSupabase();
  if (!sb) return;
  try {
    await sb.from('operational_payments').upsert({
      id: payment.id,
      provider: payment.provider,
      provider_transaction_id: payment.providerTransactionId ?? null,
      chat_id: payment.chatId ?? null,
      reservation_id: payment.reservationId ?? null,
      property_id: payment.propertyId ?? null,
      guest_id: payment.guestId ?? null,
      service_type: payment.serviceType ?? null,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      payment_url: payment.paymentUrl ?? null,
      expires_at: payment.expiresAt?.toISOString() ?? null,
      created_at: payment.createdAt.toISOString(),
      updated_at: payment.updatedAt.toISOString(),
    });
  } catch (err) {
    console.warn('[payments/db] Supabase persist failed (non-fatal):', err);
  }
}

async function persistStatusUpdate(id: string, status: PaymentStatus): Promise<void> {
  const sb = getPaymentsSupabase();
  if (!sb) return;
  try {
    await sb
      .from('operational_payments')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', id);
  } catch (err) {
    console.warn('[payments/db] Supabase status update failed (non-fatal):', err);
  }
}

export async function createPaymentRecord(payment: PaymentRequest): Promise<void> {
  warmPayment({ ...payment });
  await persistCreate(payment);
}

export async function getPaymentById(id: string): Promise<PaymentRequest | null> {
  const cached = byId.get(id);
  if (cached) return cached;

  const sb = getPaymentsSupabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from('operational_payments')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? warmPayment(paymentFromRow(data as OperationalPaymentRow)) : null;
  } catch (err) {
    console.warn('[payments/db] getPaymentById Supabase fallback failed:', err);
    return null;
  }
}

export async function getPaymentByTransactionId(transactionId: string): Promise<PaymentRequest | null> {
  // Fast path — in-memory
  const id = byProviderTxId.get(transactionId);
  if (id) return byId.get(id) ?? null;

  // Cold-start fallback — Supabase
  const sb = getPaymentsSupabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from('operational_payments')
      .select('*')
      .eq('provider_transaction_id', transactionId)
      .maybeSingle();
    if (error) throw error;
    if (data) {
      return warmPayment(paymentFromRow(data as OperationalPaymentRow));
    }
  } catch (err) {
    console.warn('[payments/db] getPaymentByTransactionId Supabase fallback failed:', err);
  }
  return null;
}

/**
 * Returns the first active (pending or requires_action) payment for a given chatId.
 * Used to prevent duplicate checkout sessions for the same guest/request.
 */
export async function getActivePaymentForContext(chatId: string): Promise<PaymentRequest | null> {
  for (const payment of Array.from(byId.values())) {
    if (
      payment.chatId === chatId &&
      (payment.status === 'PENDING_PROVIDER' || payment.status === 'pending' || payment.status === 'requires_action')
    ) {
      return payment;
    }
  }

  const sb = getPaymentsSupabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from('operational_payments')
      .select('*')
      .eq('chat_id', chatId)
      .in('status', ['PENDING_PROVIDER','pending', 'requires_action'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? warmPayment(paymentFromRow(data as OperationalPaymentRow)) : null;
  } catch (err) {
    console.warn('[payments/db] getActivePaymentForContext Supabase fallback failed:', err);
  }
  return null;
}

/**
 * Verified YooKassa webhook boundary. The terminal row itself records durable
 * completion, so a response lost after the compare-and-set is safe to retry.
 */
export async function settleVerifiedOperationalPayment(input: {
  transactionId: string; amount: number; currency: string; status: 'paid' | 'cancelled'; localOrderId?:string; merchantRef:string;
}): Promise<PaymentRequest> {
  const sb = getPaymentsSupabase();
  if (!sb?.rpc) throw new Error('payment_store_unavailable');
  const {data,error}=await sb.rpc('booking_settle_verified_yookassa_v1',{p_transaction_id:input.transactionId,p_amount:input.amount,p_currency:input.currency,p_status:input.status,p_local_order_id:input.localOrderId??null,p_merchant_ref:input.merchantRef});
  if(error||!data||data.provider!=='yookassa'||data.provider_transaction_id!==input.transactionId||data.status!==input.status||Number(data.amount)!==input.amount||data.currency!==input.currency||(input.localOrderId&&data.id!==input.localOrderId))throw Error('verified_payment_settlement_unavailable');
  return warmPayment(paymentFromRow(data as OperationalPaymentRow));
}

/**
 * Updates payment status by provider transaction ID.
 * Returns true if the status changed, false if it was already set (idempotency guard).
 */
export async function updatePaymentStatus(
  transactionId: string,
  status: PaymentStatus
): Promise<boolean> {
  const payment = await getPaymentByTransactionId(transactionId);
  if (!payment) return false;
  if (payment.status === status) return false;
  payment.status = status;
  payment.updatedAt = new Date();
  await persistStatusUpdate(payment.id, status);
  return true;
}

/**
 * Updates payment status by internal payment ID.
 * Returns true if the status changed, false if already set (idempotency guard).
 */
export async function updatePaymentStatusById(
  id: string,
  status: PaymentStatus
): Promise<boolean> {
  const payment = await getPaymentById(id);
  if (!payment) return false;
  if (payment.status === status) return false;
  payment.status = status;
  payment.updatedAt = new Date();
  await persistStatusUpdate(id, status);
  return true;
}

/** Reset store — for testing only. */
export function _resetPaymentDb(): void {
  byId.clear();
  byProviderTxId.clear();
}
