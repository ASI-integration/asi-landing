import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { supabase } from '@/lib/supabase';
import { getSession } from '@/lib/auth';
import { sendTelegramMessage } from '@/lib/telegram';
import { getIsRuHost } from '@/lib/getIsRuHost';
import { ensureAccountForUser } from '@/lib/accounts';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { requiresEmailVerification, authOutboundNoSend } from '@/lib/auth/access-policy';
import { shouldSuppressTelegramOutbound } from '@/lib/communication/telegram-outbound-safe-mode';
import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { issueAuthEmailToken } from '@/lib/auth/email-tokens';
import { dispatchAuthTransactionalEmail } from '@/lib/auth/transactional-email';

function randomPassword(): string {
  return crypto.randomBytes(24).toString('base64').replace(/[+/=]/g, '').slice(0, 24);
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const {
      name,
      email,
      phone = '',
      telegram = '',
      objectsCount = '',
      comment = '',
    } = body;

    if (!email?.trim()) {
      return NextResponse.json({ error: 'Email required' }, { status: 400 });
    }
    if (!name?.trim()) {
      return NextResponse.json({ error: 'Name required' }, { status: 400 });
    }

    const emailLower = email.trim().toLowerCase();
    const password = randomPassword();
    const passwordHash = await bcrypt.hash(password, 10);
    const verificationRequired = requiresEmailVerification();

    const { data: user, error: userError } = await supabase
      .from('users')
      .insert({
        email: emailLower,
        password_hash: passwordHash,
        email_verified_at: verificationRequired ? null : new Date().toISOString(),
      })
      .select('id, email')
      .single();

    if (userError) {
      if (userError.code === '23505') {
        return NextResponse.json({ error: 'Email already registered' }, { status: 409 });
      }
      throw userError;
    }

    const isRuHost = await getIsRuHost();

    await ensureAccountForUser(
      isRuHost
        ? { userId: user.id, email: user.email, ruCommercial: true }
        : { userId: user.id, email: user.email, deferTrial: true },
    );

    if (verificationRequired) {
      const { rawToken } = await issueAuthEmailToken(user.id, 'verify_email');
      await dispatchAuthTransactionalEmail({ to: user.email, template: 'verify_email', rawToken });
    }

    const leadLines = [
      '🆕 New onboarding / connection request',
      `Name: ${String(name).trim()}`,
      `Email: ${user.email}`,
      ...(phone ? [`Phone: ${String(phone).trim()}`] : []),
      ...(telegram ? [`Telegram: ${String(telegram).trim()}`] : []),
      ...(objectsCount ? [`Objects: ${String(objectsCount).trim()}`] : []),
      ...(comment ? [`Comment: ${String(comment).trim()}`] : []),
    ];
    if (!authOutboundNoSend() && !shouldSuppressTelegramOutbound(process.env.TELEGRAM_CHAT_ID)) {
      try {
        guardExternalEffect('onboarding_telegram_notify');
        await sendTelegramMessage(leadLines.join('\n'));
      } catch (e) {
        console.warn('[Onboarding] telegram notify failed', e);
      }
    }

    const session = await getSession();
    await bindSessionToUser(session, user.id, user.email);

    return NextResponse.json({ ok: true, userId: user.id, emailVerificationRequired: verificationRequired });
  } catch (err) {
    console.error('[Onboarding]', err);
    return NextResponse.json({ error: 'Onboarding failed' }, { status: 500 });
  }
}