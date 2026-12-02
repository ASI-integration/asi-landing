import { createHash, randomBytes } from 'node:crypto';
import { supabase } from '@/lib/supabase';

const salt = randomBytes(16).toString('hex');
const WINDOW_MS = 15 * 60 * 1000;
const limits: Record<string, { max: number; windowMs: number }> = {
  signup: { max: 8, windowMs: WINDOW_MS },
  login: { max: 20, windowMs: WINDOW_MS },
  forgot_password: { max: 6, windowMs: WINDOW_MS },
  resend_verification: { max: 5, windowMs: WINDOW_MS },
  verify_email: { max: 12, windowMs: WINDOW_MS },
  reset_password: { max: 10, windowMs: WINDOW_MS },
  google: { max: 24, windowMs: WINDOW_MS },
  change_password: { max: 8, windowMs: WINDOW_MS },
  link_google: { max: 10, windowMs: WINDOW_MS },
};

type Bucket = { count: number; expiresAt: number };
const buckets = new Map<string, Bucket>();

let pgRateLimitDisabledForTests = false;

function fp(scope: string, raw: string): string {
  return createHash('sha256').update([salt, scope, raw.toLowerCase()].join('|')).digest('hex');
}

export function resetAuthRateLimitForTests(): void {
  buckets.clear();
  pgRateLimitDisabledForTests = false;
}

export function disablePgAuthRateLimitForTests(): void {
  pgRateLimitDisabledForTests = true;
}

function reserveInMemory(
  action: keyof typeof limits,
  bucketKey: string,
  rule: { max: number; windowMs: number },
  now: number,
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  for (const [key, bucket] of buckets) {
    if (bucket.expiresAt <= now) buckets.delete(key);
  }
  const existing = buckets.get(bucketKey);
  if (!existing || existing.expiresAt <= now) {
    buckets.set(bucketKey, { count: 1, expiresAt: now + rule.windowMs });
    return { allowed: true };
  }
  if (existing.count >= rule.max) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
    };
  }
  existing.count += 1;
  return { allowed: true };
}

async function reserveViaPostgres(
  bucketKey: string,
  rule: { max: number; windowMs: number },
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number } | null> {
  const { data, error } = await supabase.rpc('auth_reserve_rate_limit', {
    p_bucket_key: bucketKey,
    p_max_hits: rule.max,
    p_window_seconds: Math.max(1, Math.ceil(rule.windowMs / 1000)),
  });
  if (error) return null;
  const row = Array.isArray(data) ? (data[0] as { allowed?: boolean; retry_after_seconds?: number } | undefined) : null;
  if (!row || typeof row.allowed !== 'boolean') return null;
  if (row.allowed) return { allowed: true };
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Number(row.retry_after_seconds) || 1),
  };
}

export async function reserveAuthAttempt(
  action: keyof typeof limits,
  fingerprintRaw: string,
  now = Date.now(),
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  const rule = limits[action];
  if (!rule) return { allowed: true };

  const bucketKey = `${action}:${fp(action, fingerprintRaw)}`;

  if (!pgRateLimitDisabledForTests) {
    try {
      const shared = await reserveViaPostgres(bucketKey, rule);
      if (shared) return shared;
    } catch {
      /* fall back to per-process bucket */
    }
  }

  return reserveInMemory(action, bucketKey, rule, now);
}