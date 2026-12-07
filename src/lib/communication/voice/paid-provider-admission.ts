import { createHash } from 'node:crypto';

/**
 * Server-only provider admission boundary. No provider credentials or browser
 * APIs; no network calls itself. The actual database connector and the global
 * Engine HOLD bridge must be wired by a trusted server caller before use.
 * A model-produced decision is not a trusted request or financial permit.
 */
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

export async function runAdmittedProviderAttempt<T>(
  input: PreparedPaidAttempt, deps: PaidProviderDependencies<T>,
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
    if (await deps.readEngineHold() !== false) return denied('engine_hold_or_unavailable');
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
    if (await deps.readEngineHold()!==false) return denied('engine_hold_after_reservation');
  } catch { return denied('engine_hold_after_reservation'); }
  try {
    const value=await deps.dispatchOnce(a,committed);
    return {status:'completed',value,requestId:a.requestId,maximumMicros:committed.maximumMicros,currency:'RUB'};
  } catch {
    // Provider may already have billed this request. Keep maximum charged.
    return {status:'unknown',reason:'provider_result_unknown_no_replay',requestId:a.requestId};
  }
}
