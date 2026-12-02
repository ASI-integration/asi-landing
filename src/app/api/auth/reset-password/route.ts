import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { readRequestJson } from '@/lib/safeRequestJson';
import { validateAuthEmailToken, markAuthEmailTokenUsed } from '@/lib/auth/email-tokens';
import { rotatePasswordAndInvalidateSessions } from '@/lib/auth/credentials';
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
  const validated = await validateAuthEmailToken(token, 'reset_password');
  if (!validated) {
    return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  try {
    await rotatePasswordAndInvalidateSessions(validated.userId, passwordHash);
  } catch {
    return NextResponse.json({ ok: false, message: 'Не удалось сменить пароль. Попробуйте позже.' }, { status: 503 });
  }
  const marked = await markAuthEmailTokenUsed(validated.tokenId);
  if (!marked) {
    return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}