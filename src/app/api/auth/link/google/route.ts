import { NextResponse } from 'next/server';
import { readRequestJson } from '@/lib/safeRequestJson';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { linkGoogleToSessionUser } from '@/lib/auth/google-oauth';
import { verifyGoogleIdToken } from '@/lib/auth/verify-google-id-token';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  const auth = await requireCabinetSession({ requireVerifiedEmail: false });
  if ('error' in auth) return auth.error;

  const parsed = await readRequestJson<{ idToken?: string }>(req);
  const idToken = parsed.ok ? (parsed.data.idToken || '').trim() : '';
  if (!idToken) {
    return NextResponse.json({ ok: false, message: 'Токен Google обязателен.' }, { status: 400 });
  }

  const rate = await reserveAuthAttempt('link_google', `user:${auth.session.userId}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком много попыток.' }, { status: 429 });
  }

  const profile = await verifyGoogleIdToken(idToken);
  const link = await linkGoogleToSessionUser(auth.session.userId, profile);
  if (!link.ok) {
    const message =
      link.code === 'GOOGLE_ALREADY_LINKED'
        ? 'Google уже привязан к этому аккаунту.'
        : 'Этот Google-аккаунт уже используется другим пользователем.';
    return NextResponse.json({ ok: false, code: link.code, message }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}