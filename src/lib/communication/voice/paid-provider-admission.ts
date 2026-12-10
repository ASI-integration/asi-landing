import { createHash } from 'node:crypto';

/**
 * Server-only provider admission boundary. No provider credentials or browser
 * APIs. Trusted server composition supplies the finance connections and either
 * the Engine fence or the product-only transport adapters.
 * A model-produced decision is not a trusted request or financial permit.
 */
import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { createPostgresAuthorizeOnce, createPostgresVerifyGuestScope, type GuestFinanceScope, type AcquireFinanceConnection } from './comm-finance-postgres';
import { createPostgresClaimedExecutor, withPostgresProductDispatchLock } from './comm-finance-dispatch-claim';
import { reservePublicSttAttempt, reserveProductVoiceIntent } from './public-stt-budget';
import { prepareProductVoiceWire, decodeProviderWire, createSaluteSpeechAudioCollector, decodeSaluteSpeechPcm } from './provider-wire-contract';
import { createGlobalFencedDispatch, validateFencedWire, type AuthoritativeExecutor } from './global-fenced-dispatch';

/** Server-provisioned scope. The request ID must remain stable for the same
 * logical attempt across workers and restarts. */
export type ProductVoiceFinance = Readonly<{
  requestId: string;
  sessionId: string;
  rateId: string;
  purpose: PaidPurpose;
  acquireAuthorizer: AcquireFinanceConnection;
  acquireExecutor: AcquireFinanceConnection;
  readEngineHold: PaidProviderDependencies<unknown>['readEngineHold'];
  executeGlobal: AuthoritativeExecutor;
}>;

export function requireProductVoiceFinance(effect: string, finance?: ProductVoiceRuntime): ProductVoiceRuntime {
  guardExternalEffect(effect);
  if (finance && isProductOnlyVoiceFinance(finance)) return finance;
  if (!finance || ![finance.acquireAuthorizer, finance.acquireExecutor, finance.readEngineHold, finance.executeGlobal]
    .every(value => typeof value === 'function')) throw new Error('PRODUCT_VOICE_FINANCE_UNAVAILABLE');
  return finance;
}

export async function dispatchProductVoiceAttempt(effect: string, finance: ProductVoiceRuntime,
  request: Omit<PreparedPaidAttempt, 'requestId' | 'sessionId' | 'rateId' | 'purpose'>): Promise<unknown> {
  const binding = requireProductVoiceFinance(effect, finance);
  if (isProductOnlyVoiceFinance(binding)) return dispatchProductOnly(effect, binding, request);
  const { requestId, sessionId, rateId, purpose, readEngineHold, acquireAuthorizer, acquireExecutor, executeGlobal }
    = binding;
  const attempt = { ...request, requestId, sessionId, rateId, purpose };
  validateFencedWire(attempt);
  const result = await runAdmittedProviderAttempt(attempt, {
    readEngineHold,
    authorizeOnce: createPostgresAuthorizeOnce(acquireAuthorizer),
    dispatchOnce: createGlobalFencedDispatch(createPostgresClaimedExecutor(acquireExecutor, async input => {
      guardExternalEffect(effect);
      return executeGlobal(input);
    })),
  });
  if (result.status !== 'completed') throw new Error(result.reason);
  return result.value;
}

export type PaidOperation = 'stt' | 'llm' | 'tts';
export type PaidPurpose = 'regular' | 'service_reserve' | 'emergency_reserve' | 'public_onboarding';
export type PreparedPaidAttempt = Readonly<{
  requestId: string;
  sessionId: string;
  rateId: string;
  provider: string;
  model: string;
  operation: PaidOperation;
  purpose: PaidPurpose;
  inputUnits: number;
  outputUnits: number;
  /** Exact serialized provider payload prepared/bounded by trusted server code. */
  payload: string;
}>;
export type AdmissionRequest = Readonly<{
  requestId: string;
  sessionId: string;
  rateId: string;
  requestHash: string;
  purpose: PaidPurpose;
  inputUnits: number;
  outputUnits: number;
}>;
/** Exact committed communication reservation. The authoritative global
 * executor must independently verify it against the ledger, not trust a caller. */
export type CommittedFinanceGrant = Readonly<{
  requestId:string; requestHash:string; currency:'RUB'; maximumMicros:number;
  provider:string; model:string; operation:PaidOperation;
}>;
export type PaidProviderDependencies<T> = {
  /** Must be an authoritative server-side observation; null/error = HOLD. */
  readEngineHold: () => Promise<boolean | null>;
  /** Must COMMIT authorize_once before returning; never retry an ambiguous grant. */
  authorizeOnce: (request: AdmissionRequest) => Promise<unknown>;
  /** Exactly one provider attempt, using the supplied prepared payload and bounds. */
  dispatchOnce: (attempt: PreparedPaidAttempt, grant: CommittedFinanceGrant) => Promise<T>;
};
export type PaidProviderResult<T> =
  | { status: 'denied'; reason: string }
  | { status: 'unknown'; reason: string; requestId: string }
  | { status: 'completed'; value: T; requestId: string; maximumMicros: number; currency: 'RUB' };

const uuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const token = (v: unknown, length: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= length && v.trim() === v;
const units = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000;

export function hashPaidAttempt(a: PreparedPaidAttempt): string {
  return createHash('sha256').update(JSON.stringify([
    a.requestId, a.sessionId, a.rateId, a.provider, a.model, a.operation,
    a.purpose, a.inputUnits, a.outputUnits, a.payload,
  ]), 'utf8').digest('hex');
}

export function runAdmittedProviderAttempt<T>(
  input: PreparedPaidAttempt, deps: PaidProviderDependencies<T>,
): Promise<PaidProviderResult<T>> {
  return authorizeAndDispatch(input, deps, () => deps.readEngineHold());
}

async function authorizeAndDispatch<T>(
  input: PreparedPaidAttempt, deps: Omit<PaidProviderDependencies<T>, 'readEngineHold'>,
  readEngineHold?: PaidProviderDependencies<T>['readEngineHold'],
): Promise<PaidProviderResult<T>> {
  const denied = (reason: string): PaidProviderResult<T> => ({status:'denied',reason});
  // Copy explicit fields; never allow a model to mutate the prepared request
  // while a database reservation is in flight.
  const a: PreparedPaidAttempt = Object.freeze({
    requestId:input.requestId,sessionId:input.sessionId,rateId:input.rateId,
    provider:input.provider,model:input.model,operation:input.operation,
    purpose:input.purpose,inputUnits:input.inputUnits,outputUnits:input.outputUnits,payload:input.payload,
  });
  if (!uuid(a.requestId) || !uuid(a.sessionId) || !token(a.rateId,160) ||
      !token(a.provider,80) || !token(a.model,160) ||
      !['stt','llm','tts'].includes(a.operation) ||
      !['regular','service_reserve','emergency_reserve','public_onboarding'].includes(a.purpose) ||
      !units(a.inputUnits) || a.inputUnits===0 || !units(a.outputUnits) ||
      (a.operation==='llm' && a.outputUnits===0) ||
      typeof a.payload!=='string' || a.payload.length===0)
    return denied('invalid_prepared_attempt');
  const hash = hashPaidAttempt(a);
  try {
    if (readEngineHold && await readEngineHold() !== false) return denied('engine_hold_or_unavailable');
  } catch { return denied('engine_hold_or_unavailable'); }
  let grant: unknown;
  try {
    grant = await deps.authorizeOnce(Object.freeze({
      requestId:a.requestId,sessionId:a.sessionId,rateId:a.rateId,requestHash:hash,
      purpose:a.purpose,inputUnits:a.inputUnits,outputUnits:a.outputUnits,
    }));
  } catch {
    // The transaction may have committed; there is no second attempt or refund.
    return {status:'unknown',reason:'grant_result_unknown_no_replay',requestId:a.requestId};
  }
  if (!grant || typeof grant!=='object') return denied('invalid_grant');
  const g=grant as Record<string,unknown>;
  if (g.allowed!==true) return denied('financial_gate_denied');
  if (g.request_id!==a.requestId || g.request_hash!==hash || g.currency!=='RUB' ||
      g.provider!==a.provider || g.model!==a.model || g.operation!==a.operation ||
      typeof g.maximum_micros!=='number' || !Number.isSafeInteger(g.maximum_micros) || g.maximum_micros<=0)
    return denied('grant_binding_mismatch');
  const committed:CommittedFinanceGrant=Object.freeze({
    requestId:a.requestId,requestHash:hash,currency:'RUB',maximumMicros:g.maximum_micros,
    provider:a.provider,model:a.model,operation:a.operation,
  });
  try {
    // Reduces the race window, but not a cross-database atomic HOLD lease.
    // Live integration must add the existing authoritative global dispatch fence.
    if (readEngineHold && await readEngineHold()!==false) return denied('engine_hold_after_reservation');
  } catch { return denied('engine_hold_after_reservation'); }
  try {
    const value=await deps.dispatchOnce(a,committed);
    return {status:'completed',value,requestId:a.requestId,maximumMicros:committed.maximumMicros,currency:'RUB'};
  } catch {
    // Provider may already have billed this request. Keep maximum charged.
    return {status:'unknown',reason:'provider_result_unknown_no_replay',requestId:a.requestId};
  }
}

declare const productOnlyBrand: unique symbol;
type ProductOnlyVoiceFinance = Readonly<{ [productOnlyBrand]: true }>;
export type ProductVoiceRuntime = ProductVoiceFinance | ProductOnlyVoiceFinance;
type ProductWire = ReturnType<typeof prepareProductVoiceWire>;
type HttpResult = Readonly<{ status: number; contentType: string; bytes: Uint8Array }>;

/** Private transport adapters. Each adapter owns its separate provider credential.
 * Each adapter must honor cancellation and wire limits, disable redirects,
 * and perform one attempt with no retry or fallback. Sber OAuth belongs
 * inside saluteStt and the WSS Upgrade and event write inside saluteTts. */
export type ProductVoiceTransports = Readonly<{
  cloudWhisper: (wire: Extract<ProductWire, { route: 'cloudWhisper' }>, signal: AbortSignal) => Promise<HttpResult>;
  saluteStt: (wire: Extract<ProductWire, { route: 'saluteStt' }>, signal: AbortSignal) => Promise<HttpResult>;
  saluteTts: (wire: Extract<ProductWire, { route: 'saluteTts' }>, signal: AbortSignal) => AsyncIterable<string>;
}>;

type ProductOnlyAuthority = Readonly<{
  /** Both roles must connect to the same provisioned product finance ledger.
   * Its gate, approved rates and caps govern the exact bound purpose. */
  acquireAuthorizer: AcquireFinanceConnection;
  acquireExecutor: AcquireFinanceConnection;
  quotaRoot: string;
  signal?: AbortSignal;
  transports: ProductVoiceTransports;
}>;
type ProductIdentity = Readonly<{ requestId: string; sessionId: string; rateId: string }>;
type ProductGuestProof = Readonly<{scope:GuestFinanceScope;verifyContext:(scope:GuestFinanceScope)=>Promise<boolean>}>;
const productBindings = new WeakMap<ProductOnlyVoiceFinance, ProductOnlyAuthority & ProductIdentity & {guestProof?:ProductGuestProof}>();

/** Trusted server composition only. Resolve the persisted public_onboarding
 * session, approved rate ID and stable logical request UUID server-side.
 * Never mint a fresh UUID on retry or construct this from browser/model scope. */
export function bindProductOnlyVoiceFinance(authority: ProductOnlyAuthority, identity: ProductIdentity): ProductVoiceRuntime {
  if (!uuid(identity.requestId) || !uuid(identity.sessionId) || !token(identity.rateId, 160) ||
      !token(authority.quotaRoot, 4096) ||
      ![authority.acquireAuthorizer, authority.acquireExecutor, authority.transports?.cloudWhisper,
        authority.transports?.saluteStt, authority.transports?.saluteTts].every(value => typeof value === 'function')) {
    throw new Error('PRODUCT_VOICE_FINANCE_UNAVAILABLE');
  }
  const binding = Object.freeze({}) as ProductOnlyVoiceFinance;
  productBindings.set(binding, Object.freeze({
    ...authority, transports: Object.freeze({ ...authority.transports }),
    requestId: identity.requestId, sessionId: identity.sessionId, rateId: identity.rateId,
  }));
  return binding;
}

/** Separate, regular-purpose product guest admission. A trusted server must
 * resolve a persisted session, stable request ID, and independently verify
 * owner/guest/booking plus consent for this exact attempt. No onboarding
 * impersonation, Engine grant, or browser-derived financial identity.
 * Requires the reviewed guest binding SQL to be deployed on the product DB.
 * Until provisioned this is a composition candidate, not an enabled route. */
export function bindGuestProductVoiceFinance(authority:ProductOnlyAuthority, identity:ProductIdentity,
 proof:ProductGuestProof):ProductVoiceRuntime {
  if(!proof||!proof.scope||proof.scope.sessionId!==identity.sessionId||typeof proof.verifyContext!=='function')
    throw Error('PRODUCT_GUEST_FINANCE_UNAVAILABLE');
  const binding=bindProductOnlyVoiceFinance(authority,identity) as ProductOnlyVoiceFinance;
  const previous=productBindings.get(binding)!;
  productBindings.set(binding,Object.freeze({...previous,guestProof:Object.freeze({
    scope:Object.freeze({...proof.scope}),verifyContext:proof.verifyContext,
  })}));
  return binding;
}

export function isGuestProductVoiceFinance(finance:ProductVoiceRuntime):boolean {
  return !!productBindings.get(finance as ProductOnlyVoiceFinance)?.guestProof;
}

export function isProductOnlyVoiceFinance(finance: ProductVoiceRuntime): finance is ProductOnlyVoiceFinance {
  return productBindings.has(finance as ProductOnlyVoiceFinance);
}

async function dispatchProductOnly(effect: string, binding: ProductOnlyVoiceFinance,
  request: Omit<PreparedPaidAttempt, 'requestId' | 'sessionId' | 'rateId' | 'purpose'>): Promise<unknown> {
  const { requestId, sessionId, rateId, acquireAuthorizer, acquireExecutor, quotaRoot, transports, guestProof, signal:clientSignal } = productBindings.get(binding)!;
  const verifyGuest=async()=>{
    if(!guestProof)return;
    if(await guestProof.verifyContext(guestProof.scope)!==true||
       await createPostgresVerifyGuestScope(acquireAuthorizer)(guestProof.scope)!==true)
      throw Error('PRODUCT_GUEST_SCOPE_DENIED');
  };
  clientSignal?.throwIfAborted();
  await verifyGuest();
  clientSignal?.throwIfAborted();
  const attempt = Object.freeze({ ...request, requestId, sessionId, rateId, purpose: guestProof?'regular' as const:'public_onboarding' as const });
  const wire = prepareProductVoiceWire(attempt,guestProof?'regular':'public_onboarding');
  const result = await authorizeAndDispatch(attempt, {
    async authorizeOnce(request) {
      // Count admission precedes any financial reservation. A rejected or
      // unknown reservation may conservatively consume a slot, never money
      // solely because quota was already exhausted.
      clientSignal?.throwIfAborted();
      if(reservePublicSttAttempt(quotaRoot,new Date(),wire.route==='saluteTts'?'tts':'stt')!=='allowed')
        return {allowed:false};
      if(!reserveProductVoiceIntent(quotaRoot,requestId))return {allowed:false};
      clientSignal?.throwIfAborted();
      return createPostgresAuthorizeOnce(acquireAuthorizer)(request);
    },
    async dispatchOnce(a, grant) {
      await verifyGuest();
      // Commit the irreversible claim before a possible provider effect.
      // Keep product gate and reservation rows locked during quota and transport.
      clientSignal?.throwIfAborted();
      return withPostgresProductDispatchLock(acquireExecutor,grant,async signal=>{
      signal.throwIfAborted();
      guardExternalEffect(effect);
      signal.throwIfAborted();
      if (wire.route === 'saluteTts') {
        const collector = createSaluteSpeechAudioCollector();
        for await (const event of transports.saluteTts(wire, signal)) {
          signal.throwIfAborted();
          const pcm = collector.push(event);
          if (pcm) return decodeSaluteSpeechPcm(a, pcm);
        }
        throw new Error('PRODUCT_VOICE_WSS_INCOMPLETE');
      }
      const response = await (wire.route === 'saluteStt'
        ? transports.saluteStt(wire, signal)
        : transports.cloudWhisper(wire, signal));
      signal.throwIfAborted();
      return decodeProviderWire(a, response.status, response.contentType, response.bytes).value;
      },clientSignal);
    },
  });
  if (result.status !== 'completed') throw new Error(result.reason);
  await verifyGuest();
  return result.value;
}
