import { NextResponse } from 'next/server';
import { getSession, isSessionSecretConfigured } from '@/lib/auth';
import { validateSessionUser } from '@/lib/auth/credentials';

export type CabinetSessionOptions = {
  requireVerifiedEmail?: boolean;
};

export async function requireCabinetSession(
  options: CabinetSessionOptions = {},
): Promise<
  | { error: NextResponse }
  | {
      session: Awaited<ReturnType<typeof getSession>>;
      emailVerified: boolean;
      fullAccess: boolean;
    }
> {
  if (!isSessionSecretConfigured()) {
    return {
      error: NextResponse.json({ ok: false, message: 'Войдите, чтобы открыть личный кабинет.' }, { status: 401 }),
    };
  }

  const session = await getSession();
  if (!session.userId) {
    return {
      error: NextResponse.json({ ok: false, message: 'Войдите, чтобы открыть личный кабинет.' }, { status: 401 }),
    };
  }

  const validated = await validateSessionUser(session);
  if (!validated) {
    session.destroy();
    return {
      error: NextResponse.json({ ok: false, message: 'Сессия истекла. Войдите снова.' }, { status: 401 }),
    };
  }

  const requireVerifiedEmail = options.requireVerifiedEmail !== false;
  if (requireVerifiedEmail && !validated.fullAccess) {
    return {
      error: NextResponse.json(
        { ok: false, code: 'EMAIL_VERIFICATION_REQUIRED', message: 'Подтвердите email, чтобы продолжить.' },
        { status: 403 },
      ),
    };
  }

  return {
    session,
    emailVerified: validated.emailVerified,
    fullAccess: validated.fullAccess,
  };
}
