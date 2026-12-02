import { getIsRuHost } from '@/lib/getIsRuHost';
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { getGoogleOAuthRedirectUri, safeAuthRedirectPath } from '@/lib/auth/app-url';
import { ensureAccountForUser } from '@/lib/accounts';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { clientIpFromRequest } from '@/lib/auth/request-ip';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { linkGoogleToSessionUser, resolveGoogleSignIn } from '@/lib/auth/google-oauth';
import { verifyGoogleIdToken } from '@/lib/auth/verify-google-id-token';

export const runtime = 'nodejs';

function getRequestOrigin(req: Request): string {
  const u = new URL(req.url);
  const proto = req.headers.get('x-forwarded-proto') || u.protocol.replace(':', '');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || u.host;
  return `${proto}://${host}`;
}

async function exchangeCodeForTokens(opts: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ id_token?: string }> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: opts.code,
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      redirect_uri: opts.redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof data.error_description === 'string'
        ? data.error_description
        : typeof data.error === 'string'
          ? data.error
          : 'token_exchange_failed';
    throw new Error(msg);
  }
  return data as { id_token?: string };
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const debug = url.searchParams.get('debug') === '1';
  const googleRedirectUri = getGoogleOAuthRedirectUri();

  const origin = getRequestOrigin(req);
  let redirectPath = '/dashboard';
  const fail = (reason: string) => {
    const u = new URL('/connect', origin);
    u.searchParams.set('google_error', reason);
    u.searchParams.set('redirect', redirectPath);
    if (debug) u.searchParams.set('debugGoogle', '1');
    return NextResponse.redirect(u);
  };

  if (!code || !state) return fail('missing_params');

  const clientId = (process.env.GOOGLE_CLIENT_ID || process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return fail('not_configured');

  const session = await getSession();
  const expectedState = session.googleOauthState;
  const plan = session.googleOauthPlan;
  const linkMode = session.googleOauthLink === '1';
  redirectPath = safeAuthRedirectPath(session.googleOauthRedirect);
  session.googleOauthState = undefined;
  session.googleOauthPlan = undefined;
  session.googleOauthRedirect = undefined;
  session.googleOauthLink = undefined;
  await session.save();

  if (!expectedState || expectedState !== state) return fail('bad_state');

  const rate = await reserveAuthAttempt('google', `callback:${clientIpFromRequest(req)}`);
  if (!rate.allowed) return fail('rate_limited');

  try {
    const tokenResp = await exchangeCodeForTokens({
      code,
      clientId,
      clientSecret,
      redirectUri: googleRedirectUri,
    });
    const idToken = (tokenResp.id_token || '').trim();
    if (!idToken) return fail('no_id_token');

    const profile = await verifyGoogleIdToken(idToken);

    if (linkMode) {
      if (!session.userId) return fail('link_requires_login');
      const link = await linkGoogleToSessionUser(session.userId, profile);
      if (!link.ok) return fail(link.code === 'GOOGLE_ALREADY_LINKED' ? 'google_already_linked' : 'google_sub_conflict');
      return NextResponse.redirect(new URL(redirectPath || '/dashboard/settings', origin));
    }

    const resolved = await resolveGoogleSignIn(profile);
    if (resolved.status !== 'login') return fail('google_legacy_recovery');

    await bindSessionToUser(session, resolved.userId, resolved.email);

    await ensureAccountForUser(
      { userId: resolved.userId, email: resolved.email, selectedPlan: plan, ...(await getIsRuHost() ? { ruCommercial: true } : { deferTrial: true }) }
    );

    return NextResponse.redirect(new URL(redirectPath, origin));
  } catch (err) {
    console.error('[GoogleOAuth][callback]', err);
    if (debug) {
      const u = new URL('/connect', origin);
      u.searchParams.set('google_error', 'callback_failed');
      u.searchParams.set('debugGoogle', '1');
      u.searchParams.set('details', err instanceof Error ? err.message : String(err ?? 'unknown_error'));
      return NextResponse.redirect(u);
    }
    return fail('callback_failed');
  }
}