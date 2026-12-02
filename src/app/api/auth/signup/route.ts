import { getIsRuHost } from '@/lib/getIsRuHost';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { supabase } from '@/lib/supabase';
import { getSession } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { ensureAccountForUser } from '@/lib/accounts';
import { readRequestJson } from '@/lib/safeRequestJson';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { issueAuthEmailToken } from '@/lib/auth/email-tokens';
import { dispatchAuthTransactionalEmail } from '@/lib/auth/transactional-email';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { requiresEmailVerification, authDebugSyntheticPathsEnabled, authOutboundNoSend } from '@/lib/auth/access-policy';
import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { clientIpFromRequest } from '@/lib/auth/request-ip';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';
import { shouldSuppressTelegramOutbound } from '@/lib/communication/telegram-outbound-safe-mode';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  let createdUserId: string | null = null;
  try {
    const parsed = await readRequestJson<{ email?: string; password?: string; plan?: unknown }>(req);
    if (!parsed.ok) {
      return NextResponse.json(
        { error: 'INVALID_BODY', message: 'Некорректное тело запроса.' },
        { status: 400 },
      );
    }
    const body = parsed.data;
    const { email, password, plan } = body;
    if (!email?.trim() || !password) {
      return NextResponse.json(
        { error: 'INVALID_INPUT', message: 'Укажите email и пароль.' },
        { status: 400 },
      );
    }
    if (password.length < 8) {
      return NextResponse.json(
        { error: 'WEAK_PASSWORD', message: 'Пароль должен быть не короче 8 символов.' },
        { status: 400 },
      );
    }

    const emailLower = email.trim().toLowerCase();
    const rate = await reserveAuthAttempt('signup', `ip:${clientIpFromRequest(req)}:${emailLower}`);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: 'RATE_LIMITED', message: 'Слишком много попыток. Попробуйте позже.' },
        { status: 429, headers: { 'Retry-After': String(rate.retryAfterSeconds) } },
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const { data: user, error: userError } = await supabase
      .from('users')
      .insert({ email: emailLower, password_hash: passwordHash, email_verified_at: null })
      .select('id, email')
      .single();

    if (userError) {
      if (userError.code === '23505') {
        return NextResponse.json(
          {
            error: 'SIGNUP_UNAVAILABLE',
            message:
              'Не удалось завершить регистрацию. Если вы уже регистрировались — войдите или восстановите пароль.',
          },
          { status: 409 },
        );
      }
      throw userError;
    }
    createdUserId = user.id;

    if (!authOutboundNoSend() && !shouldSuppressTelegramOutbound(process.env.TELEGRAM_CHAT_ID)) {
      try {
        guardExternalEffect('signup_telegram_notify');
        await sendTelegramMessage(`🆕 New user registered: ${user.email}`);
      } catch (e) {
        console.warn('[Signup] telegram notify failed', e);
      }
    }

    await ensureAccountForUser(
      {
        userId: user.id,
        email: user.email,
        selectedPlan: plan,
        ...(await getIsRuHost() ? { ruCommercial: true } : { deferTrial: true }),
      },
    );

    const verificationRequired = requiresEmailVerification();
    let syntheticVerifyPath: string | undefined;
    if (verificationRequired) {
      const { rawToken } = await issueAuthEmailToken(user.id, 'verify_email');
      const mail = await dispatchAuthTransactionalEmail({
        to: user.email,
        template: 'verify_email',
        rawToken,
      });
      syntheticVerifyPath = mail.previewPath;
    } else {
      await supabase.from('users').update({ email_verified_at: new Date().toISOString() }).eq('id', user.id);
    }

    const session = await getSession();
    await bindSessionToUser(session, user.id, user.email);

    return NextResponse.json({
      ok: true,
      userId: user.id,
      emailVerificationRequired: verificationRequired,
      ...(authDebugSyntheticPathsEnabled() && syntheticVerifyPath ? { syntheticVerifyPath } : {}),
    });
  } catch (err) {
    console.error('[Signup]', err);
    if (createdUserId) {
      try {
        await supabase.from('subscriptions').delete().eq('user_id', createdUserId);
      } catch (cleanupErr) {
        console.error('[Signup] cleanup subscriptions failed', cleanupErr);
      }
      try {
        await supabase.from('auth_email_tokens').delete().eq('user_id', createdUserId);
        await supabase.from('auth_identities').delete().eq('user_id', createdUserId);
        await supabase.from('users').delete().eq('id', createdUserId);
      } catch (cleanupErr) {
        console.error('[Signup] cleanup user failed', cleanupErr);
      }
    }
    return NextResponse.json(
      {
        error: 'SIGNUP_FAILED',
        message: 'Не удалось зарегистрировать аккаунт. Попробуйте ещё раз позже или напишите в поддержку.',
      },
      { status: 500 },
    );
  }
}