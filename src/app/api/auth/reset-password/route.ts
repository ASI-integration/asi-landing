import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { readRequestJson } from '@/lib/safeRequestJson';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';
import { applyResetPasswordAtomic } from '@/lib/auth/credentials';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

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
  const rate = await reserveAuthAttempt('reset_password', `token:${token.slice(0, 8)}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком много попыток.' }, { status: 429 });
  }

  const tokenHash = createHash('sha256').update(token).digest('hex');
  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const applied = await applyResetPasswordAtomic(tokenHash, passwordHash);
    if (!applied) {
      return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ ok: false, message: 'Не удалось сменить пароль. Попробуйте позже.' }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}