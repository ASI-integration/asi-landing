import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { readRequestJson } from '@/lib/safeRequestJson';
import { supabase } from '@/lib/supabase';
import { consumeAuthEmailToken } from '@/lib/auth/email-tokens';
import { bumpSessionGeneration } from '@/lib/auth/credentials';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';

export async function POST(req: Request) {
  const parsed = await readRequestJson<{ token?: string; password?: string }>(req);
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, message: 'Некорректный запрос.' }, { status: 400 });
  }
  const token = (parsed.data.token || '').trim();
  const password = parsed.data.password || '';
  if (!token || password.length < 8) {
    return NextResponse.json(
      { ok: false, message: 'Укажите ссылку и новый пароль не короче 8 символов.' },
      { status: 400 },
    );
  }
  const rate = reserveAuthAttempt('reset_password', `token:${token.slice(0, 8)}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком много попыток.' }, { status: 429 });
  }
  const consumed = await consumeAuthEmailToken(token, 'reset_password');
  if (!consumed) {
    return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  await bumpSessionGeneration(consumed.userId);
  const { error } = await supabase
    .from('users')
    .update({ password_hash: passwordHash })
    .eq('id', consumed.userId);
  if (error) throw error;
  return NextResponse.json({ ok: true });
}