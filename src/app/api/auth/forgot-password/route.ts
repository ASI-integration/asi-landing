import { NextResponse } from 'next/server';
import { readRequestJson } from '@/lib/safeRequestJson';
import { supabase } from '@/lib/supabase';
import { issueAuthEmailToken } from '@/lib/auth/email-tokens';
import { dispatchAuthTransactionalEmail } from '@/lib/auth/transactional-email';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { clientIpFromRequest } from '@/lib/auth/request-ip';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';

const GENERIC_OK = {
  ok: true,
  message: 'Если такой email зарегистрирован, мы отправили инструкцию по восстановлению.',
};

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  const parsed = await readRequestJson<{ email?: string }>(req);
  const emailRaw = parsed.ok ? parsed.data.email?.trim().toLowerCase() : '';
  const rate = await reserveAuthAttempt('forgot_password', `ip:${clientIpFromRequest(req)}:${emailRaw || 'empty'}`);
  if (!rate.allowed) {
    return NextResponse.json(GENERIC_OK);
  }
  if (!emailRaw) {
    return NextResponse.json(GENERIC_OK);
  }

  const { data: user } = await supabase
    .from('users')
    .select('id, email')
    .eq('email', emailRaw)
    .maybeSingle();

  if (user?.id) {
    const { rawToken } = await issueAuthEmailToken(user.id, 'reset_password');
    await dispatchAuthTransactionalEmail({ to: user.email, template: 'reset_password', rawToken });
  }

  return NextResponse.json(GENERIC_OK);
}