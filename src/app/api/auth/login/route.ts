import { getIsRuHost } from '@/lib/getIsRuHost';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { supabase } from '@/lib/supabase';
import { getSession } from '@/lib/auth';
import { ensureAccountForUser } from '@/lib/accounts';
import { readRequestJson } from '@/lib/safeRequestJson';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { clientIpFromRequest } from '@/lib/auth/request-ip';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { isEmailVerified } from '@/lib/auth/credentials';

const GENERIC_AUTH_FAILURE = 'Неверный email или пароль.';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  try {
    const parsed = await readRequestJson<{ email?: string; password?: string; plan?: unknown }>(req);
    if (!parsed.ok) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const { email, password, plan } = parsed.data;
    if (!email?.trim() || !password) {
      return NextResponse.json({ error: 'Email and password required' }, { status: 400 });
    }

    const emailLower = email.trim().toLowerCase();
    const rate = await reserveAuthAttempt('login', `ip:${clientIpFromRequest(req)}:${emailLower}`);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'RATE_LIMITED', message: 'Слишком много попыток. Попробуйте позже.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
      );
    }

    const { data: user, error } = await supabase
      .from('users')
      .select('id, email, password_hash, email_verified_at, session_generation')
      .eq('email', emailLower)
      .single();

    if (error || !user) {
      return NextResponse.json({ error: GENERIC_AUTH_FAILURE }, { status: 401 });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return NextResponse.json({ error: GENERIC_AUTH_FAILURE }, { status: 401 });
    }

    const session = await getSession();
    await bindSessionToUser(session, user.id, user.email);

    await ensureAccountForUser(
      { userId: user.id, email: user.email, selectedPlan: plan, ...(await getIsRuHost() ? { ruCommercial: true } : { deferTrial: true }) }
    );

    return NextResponse.json({
      ok: true,
      userId: user.id,
      emailVerified: isEmailVerified(user),
    });
  } catch (err) {
    console.error('[Login]', err);
    return NextResponse.json({ error: 'Login failed' }, { status: 500 });
  }
}