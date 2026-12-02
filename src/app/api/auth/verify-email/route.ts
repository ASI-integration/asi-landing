import { NextResponse } from 'next/server';
import { readRequestJson } from '@/lib/safeRequestJson';
import { validateAuthEmailToken, markAuthEmailTokenUsed } from '@/lib/auth/email-tokens';
import { markEmailVerified } from '@/lib/auth/credentials';
import { getSession } from '@/lib/auth';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';

export async function GET() {
  return NextResponse.json(
    { ok: false, message: 'Подтвердите email запросом POST с телом {"token":"..."}.' },
    { status: 405 },
  );
}

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  const parsed = await readRequestJson<{ token?: string }>(req);
  const token = parsed.ok ? (parsed.data.token || '').trim() : '';
  if (!token) {
    return NextResponse.json({ ok: false, message: 'Ссылка недействительна.' }, { status: 400 });
  }
  return completeVerification(token, req);
}

async function completeVerification(token: string, req: Request) {
  const rate = await reserveAuthAttempt('verify_email', `token:${token.slice(0, 8)}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком много попыток.' }, { status: 429 });
  }
  const validated = await validateAuthEmailToken(token, 'verify_email');
  if (!validated) {
    return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
  }
  const marked = await markAuthEmailTokenUsed(validated.tokenId);
  if (!marked) {
    return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
  }
  await markEmailVerified(validated.userId);
  const session = await getSession();
  if (session.userId === validated.userId) {
    await bindSessionToUser(session, validated.userId, session.email || '');
  }
  return NextResponse.json({ ok: true });
}