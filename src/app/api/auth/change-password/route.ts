import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { readRequestJson } from '@/lib/safeRequestJson';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { loadUserById, rotatePasswordAndInvalidateSessions } from '@/lib/auth/credentials';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';
import { getSession } from '@/lib/auth';
import { bindSessionToUser } from '@/lib/auth/session-bindings';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  const auth = await requireCabinetSession({ requireVerifiedEmail: false });
  if ('error' in auth) return auth.error;

  const parsed = await readRequestJson<{ currentPassword?: string; newPassword?: string }>(req);
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, message: 'Некорректный запрос.' }, { status: 400 });
  }
  const { currentPassword, newPassword } = parsed.data;
  if (!currentPassword || !newPassword || newPassword.length < 8) {
    return NextResponse.json({ ok: false, message: 'Проверьте текущий и новый пароль (минимум 8 символов).' }, { status: 400 });
  }

  const rate = await reserveAuthAttempt('change_password', `user:${auth.session.userId}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком много попыток.' }, { status: 429 });
  }

  const user = await loadUserById(auth.session.userId);
  if (!user) {
    return NextResponse.json({ ok: false, message: 'Аккаунт не найден.' }, { status: 404 });
  }
  const valid = await bcrypt.compare(currentPassword, user.password_hash);
  if (!valid) {
    return NextResponse.json({ ok: false, message: 'Текущий пароль неверен.' }, { status: 401 });
  }
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const generation = await rotatePasswordAndInvalidateSessions(user.id, passwordHash);
  const session = await getSession();
  session.sessionGeneration = generation;
  await bindSessionToUser(session, user.id, user.email);
  return NextResponse.json({ ok: true });
}