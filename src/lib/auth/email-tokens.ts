import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { supabase } from '@/lib/supabase';

export type AuthEmailTokenPurpose = 'verify_email' | 'reset_password';

const TTL_MS: Record<AuthEmailTokenPurpose, number> = {
  verify_email: 24 * 60 * 60 * 1000,
  reset_password: 60 * 60 * 1000,
};

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function generateRawAuthToken(): string {
  return randomBytes(32).toString('base64url');
}

async function revokeUnusedTokens(userId: string, purpose: AuthEmailTokenPurpose): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await supabase
    .from('auth_email_tokens')
    .update({ used_at: now })
    .eq('user_id', userId)
    .eq('purpose', purpose)
    .is('used_at', null);
  if (error) throw error;
}

export async function issueAuthEmailToken(
  userId: string,
  purpose: AuthEmailTokenPurpose,
): Promise<{ rawToken: string; expiresAt: string }> {
  await revokeUnusedTokens(userId, purpose);
  const rawToken = generateRawAuthToken();
  const expiresAt = new Date(Date.now() + TTL_MS[purpose]).toISOString();
  const { error } = await supabase.from('auth_email_tokens').insert({
    user_id: userId,
    purpose,
    token_hash: hashToken(rawToken),
    expires_at: expiresAt,
  });
  if (error) throw error;
  return { rawToken, expiresAt };
}

export type ValidatedAuthEmailToken = { tokenId: string; userId: string };

export async function validateAuthEmailToken(
  rawToken: string,
  purpose: AuthEmailTokenPurpose,
): Promise<ValidatedAuthEmailToken | null> {
  const tokenHash = hashToken(rawToken.trim());
  const { data: row, error } = await supabase
    .from('auth_email_tokens')
    .select('id, user_id, expires_at, used_at')
    .eq('token_hash', tokenHash)
    .eq('purpose', purpose)
    .maybeSingle();
  if (error) throw error;
  if (!row || row.used_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return { tokenId: row.id as string, userId: row.user_id as string };
}

export async function markAuthEmailTokenUsed(tokenId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('auth_email_tokens')
    .update({ used_at: new Date().toISOString() })
    .eq('id', tokenId)
    .is('used_at', null)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return Boolean(data?.id);
}

export async function consumeAuthEmailToken(
  rawToken: string,
  purpose: AuthEmailTokenPurpose,
): Promise<{ userId: string } | null> {
  const validated = await validateAuthEmailToken(rawToken, purpose);
  if (!validated) return null;
  const marked = await markAuthEmailTokenUsed(validated.tokenId);
  if (!marked) return null;
  return { userId: validated.userId };
}

export function constantTimeTokenEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}