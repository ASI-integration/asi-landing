import { NextResponse } from 'next/server';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { issueAuthEmailToken } from '@/lib/auth/email-tokens';
import { dispatchAuthTransactionalEmail } from '@/lib/auth/transactional-email';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { authDebugSyntheticPathsEnabled } from '@/lib/auth/access-policy';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  const auth = await requireCabinetSession({ requireVerifiedEmail: false });
  if ('error' in auth) return auth.error;
  if (auth.emailVerified) {
    return NextResponse.json({ ok: true, alreadyVerified: true });
  }
  const email = auth.session.email;
  const rate = await reserveAuthAttempt('resend_verification', `user:${auth.session.userId}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком частые запросы. Подождите немного.' }, { status: 429 });
  }
  const { rawToken } = await issueAuthEmailToken(auth.session.userId, 'verify_email');
  const mail = await dispatchAuthTransactionalEmail({ to: email, template: 'verify_email', rawToken });
  return NextResponse.json({
    ok: true,
    noSend: mail.noSend,
    ...(authDebugSyntheticPathsEnabled() ? { syntheticVerifyPath: mail.previewPath } : {}),
  });
}