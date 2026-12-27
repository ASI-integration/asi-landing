import { getIsRuHost } from '@/lib/getIsRuHost';
import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import bcrypt from 'bcryptjs';
import { supabase } from '@/lib/supabase';
import { getSession, isSessionSecretConfigured } from '@/lib/auth';
import { existingGoogleAccount } from '@/lib/auth/google-existing';
import { ensureAccountForUser } from '@/lib/accounts';
import { readRequestJson } from '@/lib/safeRequestJson';

function randomPassword(): string {
  return crypto.randomBytes(24).toString('base64').replace(/[+/=]/g, '').slice(0, 24);
}

export const runtime = 'nodejs';

export async function POST(req: Request) {
  let debug = false;
  let loginOnly = false;
  const denied = () => NextResponse.json({ error: 'Google login failed' }, { status: 401 });
  try {
    const parsed = await readRequestJson<{ idToken?: string; intent?: 'login'; plan?: unknown; debug?: boolean }>(req);
    if (!parsed.ok) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const body = parsed.data;
    const { idToken, plan } = body;
    loginOnly = body.intent === 'login';
    if (loginOnly && !isSessionSecretConfigured()) return denied();
    debug = !loginOnly && Boolean(body?.debug);
    if (!idToken) {
      return NextResponse.json({ error: 'idToken required' }, { status: 400 });
    }

    const clientId = process.env.GOOGLE_CLIENT_ID || process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    if (!clientId) {
      return NextResponse.json({ error: 'Google auth not configured' }, { status: 500 });
    }

    const client = new OAuth2Client(clientId);
    const ticket = await client.verifyIdToken({
      idToken,
      audience: clientId,
    });

    const payload = ticket.getPayload();
    const aud = payload?.aud;
    if (aud && aud !== clientId) {
      return NextResponse.json(
        { error: 'Google token audience mismatch', ...(debug ? { details: { expectedAud: clientId, receivedAud: aud } } : {}) },
        { status: 401 }
      );
    }
    const email = payload?.email?.toLowerCase();
    if (!email) {
      return NextResponse.json({ error: 'Google account email missing' }, { status: 400 });
    }

    // Find existing user
    const { data: existing, error: lookupErr } = await supabase
      .from('users')
      .select('id, email')
      .eq('email', email)
      .maybeSingle();
    if (lookupErr) throw lookupErr;

    if (loginOnly && !await existingGoogleAccount(payload, clientId, existing)) return denied();
    let userId = existing?.id as string | undefined;

    if (!userId) {
      if (loginOnly) return denied();
      // users.password_hash is NOT NULL; create a valid bcrypt hash for compatibility with email login.
      const passwordHash = await bcrypt.hash(randomPassword(), 10);
      const { data: created, error: createErr } = await supabase
        .from('users')
        .insert({ email, password_hash: passwordHash })
        .select('id, email')
        .single();
      if (createErr) throw createErr;
      userId = created.id;

      // Registration never starts the pilot clock.
    }

    const session = await getSession();
    if (loginOnly && session.userId && session.userId !== userId) return denied();
    session.userId = userId!;
    session.email = email;
    await session.save();

    if (!loginOnly) await ensureAccountForUser(
      { userId: userId!, email, selectedPlan: plan, ...(await getIsRuHost() ? { ruCommercial: true } : { deferTrial: true }) }
    );

    return NextResponse.json({ ok: true, userId });
  } catch (err) {
    if (loginOnly) return denied();
    console.error('[GoogleAuth]', err);
    const message = err instanceof Error ? err.message : 'unknown_error';
    return NextResponse.json(
      { error: 'Google login failed', ...(debug && typeof message === 'string' ? { details: message } : {}) },
      { status: 500 }
    );
  }
}

