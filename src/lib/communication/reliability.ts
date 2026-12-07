import { createHash } from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

export function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input).digest('base64url');
}

export function jitterMs(baseMs: number): number {
  const r = Math.random();
  return Math.max(0, Math.floor(baseMs * (0.7 + 0.6 * r)));
}

export type RetryDecision = {
  retryable: boolean;
  reason: string;
};

export function classifyRetryableError(err: unknown): RetryDecision {
  const msg =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === 'string'
        ? err
        : JSON.stringify(err);

  const m = msg.toLowerCase();

  // Common transient/network failure signatures
  if (
    m.includes('timeout') ||
    m.includes('timed out') ||
    m.includes('econnreset') ||
    m.includes('eai_again') ||
    m.includes('enotfound') ||
    m.includes('socket hang up') ||
    m.includes('429') ||
    m.includes('rate limit') ||
    m.includes('503') ||
    m.includes('502') ||
    m.includes('504')
  ) {
    return { retryable: true, reason: 'transient_network_or_rate_limit' };
  }

  return { retryable: false, reason: 'non_retryable' };
}

export async function retry<T>(params: {
  attempts: number;
  baseDelayMs: number;
  onAttempt?: (info: { attempt: number; error?: unknown; decision?: RetryDecision }) => void;
  fn: () => Promise<T>;
  isSuccess?: (value: T) => boolean;
}): Promise<{ ok: boolean; value?: T; attempts: number; lastError?: unknown; lastDecision?: RetryDecision }> {
  const max = Math.max(1, params.attempts);
  let lastError: unknown = undefined;
  let lastDecision: RetryDecision | undefined = undefined;

  for (let attempt = 1; attempt <= max; attempt++) {
    try {
      params.onAttempt?.({ attempt });
      const v = await params.fn();
      const ok = params.isSuccess ? params.isSuccess(v) : true;
      if (ok) return { ok: true, value: v, attempts: attempt };
      // Treat "false-y success value" as error-ish for retry logic.
      lastError = new Error('retry: unsuccessful result');
      lastDecision = { retryable: true, reason: 'unsuccessful_result' };
      params.onAttempt?.({ attempt, error: lastError, decision: lastDecision });
    } catch (err) {
      lastError = err;
      lastDecision = classifyRetryableError(err);
      params.onAttempt?.({ attempt, error: err, decision: lastDecision });
      if (!lastDecision.retryable) {
        return { ok: false, attempts: attempt, lastError, lastDecision };
      }
    }

    if (attempt < max) {
      const delay = jitterMs(params.baseDelayMs * Math.pow(2, attempt - 1));
      await new Promise(r => setTimeout(r, delay));
    }
  }

  return { ok: false, attempts: max, lastError, lastDecision };
}


type MemoryScope = Readonly<{accountId:string;guestId:string;propertyId:string;reservationId:string;channel:'telegram';authenticatedExternalRef:string}>;
const scopedTurn = new AsyncLocalStorage<{key:string;chatId:number;active:boolean}>();
/** Trusted caller must have verified the complete binding before entering.
 * Never reinterpret the physical chat ID as a memory namespace. */
export async function withVerifiedGuestMemory<T>(binding:MemoryScope, run:()=>Promise<T>):Promise<T>{
  const ids=[binding.accountId,binding.guestId,binding.propertyId,binding.reservationId];
  const actor=binding.authenticatedExternalRef;
  if(scopedTurn.getStore()||binding.channel!=='telegram'||
     ids.some(v=>typeof v!=='string'||!v||v.length>320||/\s/u.test(v))||
     !/^[1-9][0-9]{0,15}$/.test(actor)||!Number.isSafeInteger(Number(actor)))throw Error('invalid_guest_memory_scope');
  const scope={key:'guest-v1-'+createHash('sha256').update(JSON.stringify([binding.channel,...ids,actor])).digest('hex'),
    chatId:Number(actor),active:true};
  try{return await scopedTurn.run(scope,run);}finally{scope.active=false;}
}
export function communicationMemoryKey(chatId:number):number|string{
  const scope=scopedTurn.getStore();
  if(!scope)return chatId;
  if(!scope.active||chatId!==scope.chatId)throw Error('guest_memory_scope_denied');
  return scope.key;
}
