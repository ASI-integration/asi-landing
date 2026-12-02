import { getIsRuHost } from '@/lib/getIsRuHost';
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { ensureAccountForUser } from '@/lib/accounts';
import { readRequestJson } from '@/lib/safeRequestJson';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { resolveGoogleSignIn } from '@/lib/auth/google-oauth';
import { verifyGoogleIdToken } from '@/lib/auth/verify-google-id-token';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  let debug = false;
  try {
    const parsed = await readRequestJson<{ idToken?: string; plan?: unknown; debug?: boolean }>(req);
    if (!parsed.ok) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const body = parsed.data;
    const { idToken, plan } = body;
    debug = Boolean(body?.debug);
    if (!idToken) {
      return NextResponse.json({ error: 'idToken required' }, { status: 400 });
    }

    const rate = reserveAuthAttempt('google', `gis:${req.headers.get('x-forwarded-for') || 'local'}`);
    if (!rate.allowed) {
      return NextResponse.json({ error: 'RATE_LIMITED', message: 'Слишком много попыток.' }, { status: 429 });
    }

    const profile = await verifyGoogleIdToken(idToken);
    const resolved = await resolveGoogleSignIn(profile);
    if (resolved.status !== 'login') {
      return NextResponse.json(
        {
          error: resolved.code,
          message: 'Этот email уже зарегистрирован. Войдите по паролю и привяжите Google в настройках.',
        },
        { status: 409 },
      );
    }

    const session = await getSession();
    await bindSessionToUser(session, resolved.userId, resolved.email);

    await ensureAccountForUser(
      {
        userId: resolved.userId,
        email: resolved.email,
        selectedPlan: plan,
        ...(await getIsRuHost() ? { ruCommercial: true } : { deferTrial: true }),
      },
    );

    return NextResponse.json({ ok: true, userId: resolved.userId, emailVerified: resolved.emailVerified });
  } catch (err) {
    console.error('[GoogleAuth]', err);
    const message = err instanceof Error ? err.message : 'unknown_error';
    return NextResponse.json(
      { error: 'Google login failed', ...(debug && typeof message === 'string' ? { details: message } : {}) },
      { status: 500 }
    );
  }
}