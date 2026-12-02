import { NextResponse } from 'next/server';
import { readRequestJson } from '@/lib/safeRequestJson';
import { consumeAuthEmailToken } from '@/lib/auth/email-tokens';
import { markEmailVerified } from '@/lib/auth/credentials';
import { getSession } from '@/lib/auth';
import { bindSessionToUser } from '@/lib/auth/session-bindings';
import { reserveAuthAttempt } from '@/lib/auth/rate-limit';

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token')?.trim() || '';
  if (!token) {
    return NextResponse.json({ ok: false, message: 'Ссылка недействительна.' }, { status: 400 });
  }
  return completeVerification(token, req);
}

export async function POST(req: Request) {
  const parsed = await readRequestJson<{ token?: string }>(req);
  const token = parsed.ok ? (parsed.data.token || '').trim() : '';
  if (!token) {
    return NextResponse.json({ ok: false, message: 'Ссылка недействительна.' }, { status: 400 });
  }
  return completeVerification(token, req);
}

async function completeVerification(token: string, req: Request) {
  const rate = reserveAuthAttempt('verify_email', `token:${token.slice(0, 8)}`);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, message: 'Слишком много попыток.' }, { status: 429 });
  }
  const consumed = await consumeAuthEmailToken(token, 'verify_email');
  if (!consumed) {
    return NextResponse.json({ ok: false, message: 'Ссылка устарела или уже использована.' }, { status: 400 });
  }
  await markEmailVerified(consumed.userId);
  const session = await getSession();
  if (session.userId === consumed.userId) {
    await bindSessionToUser(session, consumed.userId, session.email || '');
  }
  return NextResponse.json({ ok: true });
}