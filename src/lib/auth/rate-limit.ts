import { createHash, randomBytes } from 'node:crypto';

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

function fp(scope: string, raw: string): string {
  return createHash('sha256').update([salt, scope, raw.toLowerCase()].join('|')).digest('hex');
}

export function resetAuthRateLimitForTests(): void {
  buckets.clear();
}

export function reserveAuthAttempt(
  action: keyof typeof limits,
  fingerprintRaw: string,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  const rule = limits[action];
  if (!rule) return { allowed: true };
  for (const [key, bucket] of buckets) {
    if (bucket.expiresAt <= now) buckets.delete(key);
  }
  const key = `${action}:${fp(action, fingerprintRaw)}`;
  const existing = buckets.get(key);
  if (!existing || existing.expiresAt <= now) {
    buckets.set(key, { count: 1, expiresAt: now + rule.windowMs });
    return { allowed: true };
  }
  if (existing.count >= rule.max) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)) };
  }
  existing.count += 1;
  return { allowed: true };
}