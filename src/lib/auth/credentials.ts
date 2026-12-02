import { supabase } from '@/lib/supabase';
import type { SessionData } from '@/lib/auth';
import { requiresEmailVerification } from '@/lib/auth/access-policy';

export type UserCredentialRow = {
  id: string;
  email: string;
  password_hash: string;
  email_verified_at: string | null;
  session_generation: number;
};

export type ValidatedSessionUser = {
  user: UserCredentialRow;
  emailVerified: boolean;
  fullAccess: boolean;
  sessionGeneration: number;
};

export async function loadUserById(userId: string): Promise<UserCredentialRow | null> {
  const { data, error } = await supabase
    .from('users')
    .select('id, email, password_hash, email_verified_at, session_generation')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as UserCredentialRow | null) ?? null;
}

export function isEmailVerified(user: Pick<UserCredentialRow, 'email_verified_at'>): boolean {
  return Boolean(user.email_verified_at);
}

export function hasFullAccess(user: Pick<UserCredentialRow, 'email_verified_at'>): boolean {
  if (!requiresEmailVerification()) return true;
  return isEmailVerified(user);
}

export async function validateSessionUser(
  session: Pick<SessionData, 'userId' | 'sessionGeneration'>,
): Promise<ValidatedSessionUser | null> {
  if (!session.userId) return null;
  const user = await loadUserById(session.userId);
  if (!user) return null;
  const generation = typeof session.sessionGeneration === 'number' ? session.sessionGeneration : 1;
  const serverGen = Number(user.session_generation ?? 1);
  if (generation !== serverGen) return null;
  const emailVerified = isEmailVerified(user);
  return {
    user,
    emailVerified,
    fullAccess: hasFullAccess(user),
    sessionGeneration: serverGen,
  };
}

export async function bumpSessionGeneration(userId: string): Promise<number> {
  const user = await loadUserById(userId);
  const next = Number(user?.session_generation ?? 1) + 1;
  const { error } = await supabase.from('users').update({ session_generation: next }).eq('id', userId);
  if (error) throw error;
  return next;
}

/** Atomically rotates password hash and invalidates all prior iron-session tickets. */
export async function rotatePasswordAndInvalidateSessions(
  userId: string,
  passwordHash: string,
): Promise<number> {
  const user = await loadUserById(userId);
  if (!user) throw new Error('user_not_found');
  const currentGen = Number(user.session_generation ?? 1);
  const next = currentGen + 1;
  const { data, error } = await supabase
    .from('users')
    .update({ password_hash: passwordHash, session_generation: next })
    .eq('id', userId)
    .eq('session_generation', currentGen)
    .select('session_generation')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('session_generation_conflict');
  return next;
}

export async function markEmailVerified(userId: string): Promise<void> {
  const { error } = await supabase
    .from('users')
    .update({ email_verified_at: new Date().toISOString() })
    .eq('id', userId);
  if (error) throw error;
}

export async function applyResetPasswordAtomic(
  tokenHash: string,
  passwordHash: string,
): Promise<{ userId: string; sessionGeneration: number } | null> {
  const { data, error } = await supabase.rpc('auth_reset_password_atomic', {
    p_token_hash: tokenHash,
    p_password_hash: passwordHash,
  });
  if (error) throw error;
  const row = Array.isArray(data)
    ? (data[0] as { user_id?: string; new_generation?: number } | undefined)
    : null;
  if (!row?.user_id) return null;
  return {
    userId: String(row.user_id),
    sessionGeneration: Number(row.new_generation ?? 1),
  };
}