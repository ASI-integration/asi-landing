import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { supabase } from '@/lib/supabase';
import { findIdentityByProviderSubject, linkIdentity } from '@/lib/auth/identities';
import { markEmailVerified } from '@/lib/auth/credentials';

export type GoogleProfile = {
  sub: string;
  email: string;
  emailVerified: boolean;
};

export type GoogleSignInResult =
  | { status: 'login'; userId: string; email: string; emailVerified: boolean; created: boolean }
  | { status: 'link_required'; code: 'GOOGLE_EMAIL_EXISTS' };

function randomPassword(): string {
  return crypto.randomBytes(24).toString('base64').replace(/[+/=]/g, '').slice(0, 24);
}

/**
 * Resolves Google sign-in without merging existing password accounts by email alone.
 * Stable key is Google `sub` stored in auth_identities.
 */
export async function resolveGoogleSignIn(profile: GoogleProfile): Promise<GoogleSignInResult> {
  const email = profile.email.trim().toLowerCase();
  const identity = await findIdentityByProviderSubject('google', profile.sub);
  if (identity) {
    const { data: user, error } = await supabase
      .from('users')
      .select('id, email, email_verified_at')
      .eq('id', identity.user_id)
      .maybeSingle();
    if (error) throw error;
    if (!user) throw new Error('google_identity_orphan');
    return {
      status: 'login',
      userId: user.id,
      email: user.email,
      emailVerified: Boolean(user.email_verified_at),
      created: false,
    };
  }

  const { data: emailUser, error: lookupErr } = await supabase
    .from('users')
    .select('id, email, email_verified_at')
    .eq('email', email)
    .maybeSingle();
  if (lookupErr) throw lookupErr;

  if (emailUser?.id) {
    return { status: 'link_required', code: 'GOOGLE_EMAIL_EXISTS' };
  }

  const passwordHash = await bcrypt.hash(randomPassword(), 10);
  const now = new Date().toISOString();
  const { data: created, error: createErr } = await supabase
    .from('users')
    .insert({
      email,
      password_hash: passwordHash,
      email_verified_at: profile.emailVerified ? now : null,
    })
    .select('id, email, email_verified_at')
    .single();
  if (createErr) throw createErr;

  await linkIdentity({
    userId: created.id,
    provider: 'google',
    providerSubject: profile.sub,
    emailAtLinkTime: email,
  });

  return {
    status: 'login',
    userId: created.id,
    email: created.email,
    emailVerified: Boolean(created.email_verified_at),
    created: true,
  };
}

export async function linkGoogleToSessionUser(
  userId: string,
  profile: GoogleProfile,
): Promise<{ ok: true } | { ok: false; code: 'GOOGLE_ALREADY_LINKED' | 'GOOGLE_SUB_CONFLICT' }> {
  const bySub = await findIdentityByProviderSubject('google', profile.sub);
  if (bySub) {
    if (bySub.user_id === userId) return { ok: true };
    return { ok: false, code: 'GOOGLE_SUB_CONFLICT' };
  }
  const { data: existingLink } = await supabase
    .from('auth_identities')
    .select('id')
    .eq('user_id', userId)
    .eq('provider', 'google')
    .maybeSingle();
  if (existingLink) {
    return { ok: false, code: 'GOOGLE_ALREADY_LINKED' };
  }

  const { data: user, error: userErr } = await supabase
    .from('users')
    .select('email, email_verified_at')
    .eq('id', userId)
    .maybeSingle();
  if (userErr) throw userErr;
  const userEmail = String(user?.email || '').trim().toLowerCase();
  const googleEmail = profile.email.trim().toLowerCase();

  await linkIdentity({
    userId,
    provider: 'google',
    providerSubject: profile.sub,
    emailAtLinkTime: googleEmail,
  });
  if (profile.emailVerified && googleEmail === userEmail && !user?.email_verified_at) {
    await markEmailVerified(userId);
  }
  return { ok: true };
}