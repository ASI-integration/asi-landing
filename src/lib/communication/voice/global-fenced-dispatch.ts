import {hashPaidAttempt,type CommittedFinanceGrant,type PreparedPaidAttempt} from './paid-provider-admission';
import {prepareProviderWire,decodeProviderWire,prepareSaluteSpeechAttempt,decodeSaluteSpeechPcm} from './provider-wire-contract';

/**
 * Handoff contract to the existing authoritative global Engine executor.
 * NOT a second financial gate. No fetch, credentials, database mutation,
 * fallback or direct provider callback. This adapter cannot itself prove
 * global atomicity: the executor must do that in the protected runtime.
 *
 * Executor requirements:
 * - independently reread the committed PostgreSQL reservation and exact hash;
 * - verify approved route/model/unit tariff and independently reserve the
 *   conservative global maximum, with authoritative HOLD/cap/scope checks;
 * - serialize dispatch admission against policy changes, claim durably once
 *   before the irreversible effect, and never retry an uncertain effect;
 * - derive the exact pinned wire mapping anew, enforce response byte/time
 *   bounds, no redirects or fallbacks, and preserve unknown spend.
 * A returned receipt is not a provider billing/settlement receipt.
 */
export const WIRE_CONTRACT_VERSION='asi-voice-wire-1' as const;
export const WSS_WIRE_CONTRACT_VERSION='asi-voice-wss-1' as const;
export type VoiceWireVersion=typeof WIRE_CONTRACT_VERSION|typeof WSS_WIRE_CONTRACT_VERSION;
export function validateFencedWire(a:PreparedPaidAttempt){
  if(a.provider==='cloudru'&&a.operation==='tts'){
    const plan=prepareSaluteSpeechAttempt(a);
    return {version:WSS_WIRE_CONTRACT_VERSION,maxResponseBytes:plan.maxResponseBytes} as const;
  }
  return {version:WIRE_CONTRACT_VERSION,maxResponseBytes:prepareProviderWire(a).maxResponseBytes} as const;
}
export type FencedDispatchRequest=Readonly<{
  attempt:PreparedPaidAttempt;
  reservation:CommittedFinanceGrant;
  minimumGlobalKopecks:number;
  wireVersion:VoiceWireVersion;
}>;
export type FencedDispatchReceipt=Readonly<{
  status:'completed';
  requestId:string;
  requestHash:string;
  globalReservationId:string;
  reservedKopecks:number;
  wireVersion:VoiceWireVersion;
  httpStatus?:number;
  websocketStatus?:'completed';
  contentType:string;
  bytes:Uint8Array;
}>;
/** Trusted local service only; not a public HTTP route or model tool. */
export type AuthoritativeExecutor=(request:FencedDispatchRequest)=>Promise<unknown>;

const reject=():never=>{throw new Error('GLOBAL_DISPATCH_UNKNOWN_NO_REPLAY');};
export function createGlobalFencedDispatch(executeReservedOnce:AuthoritativeExecutor){
  return async(input:PreparedPaidAttempt,grant:CommittedFinanceGrant):Promise<unknown>=>{
    // Snapshot primitives; do not retain mutable objects through an await.
    const a=Object.freeze({...input});
    const g=Object.freeze({...grant});
    const hash=hashPaidAttempt(a);
    if(!g||g.requestId!==a.requestId||g.requestHash!==hash||g.provider!==a.provider||
       g.model!==a.model||g.operation!==a.operation||g.currency!=='RUB'||
       !Number.isSafeInteger(g.maximumMicros)||g.maximumMicros<=0)return reject();
    // Reject malformed wire payloads before asking the global executor.
    // The executor independently recomputes and pins this version; the actual
    // serialized multipart boundary is not supplied by an untrusted caller.
    const plan=validateFencedWire(a);
    // 1 kopeck = 10,000 RUB micros. Integer rounding always goes upward.
    const minimumGlobalKopecks=Number((BigInt(g.maximumMicros)+BigInt(9999))/BigInt(10000));
    const req:FencedDispatchRequest=Object.freeze({
      attempt:a,reservation:g,minimumGlobalKopecks,wireVersion:plan.version,
    });
    let receipt:unknown;
    try{receipt=await executeReservedOnce(req);}catch{return reject();}
    if(!receipt||typeof receipt!=='object')return reject();
    const r=receipt as Partial<FencedDispatchReceipt>;
    if(r.status!=='completed'||r.requestId!==a.requestId||r.requestHash!==hash||
       r.wireVersion!==plan.version||
       typeof r.globalReservationId!=='string'||!r.globalReservationId.trim()||r.globalReservationId.length>128||
       typeof r.reservedKopecks!=='number'||!Number.isSafeInteger(r.reservedKopecks)||
       r.reservedKopecks<minimumGlobalKopecks||
       typeof r.contentType!=='string'||r.contentType.length>128||
       !(r.bytes instanceof Uint8Array)||!r.bytes.byteLength||r.bytes.byteLength>plan.maxResponseBytes)return reject();
    // No implicit refund or retries on decoding failures.
    if(plan.version===WSS_WIRE_CONTRACT_VERSION){
      if(r.websocketStatus!=='completed'||r.httpStatus!==undefined||r.contentType!=='audio/pcm')return reject();
      return decodeSaluteSpeechPcm(a,new Uint8Array(r.bytes));
    }
    if(r.httpStatus!==200||r.websocketStatus!==undefined)return reject();
    return decodeProviderWire(a,r.httpStatus,r.contentType,new Uint8Array(r.bytes)).value;
  };
}
