import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';

export async function POST(req: Request) {
  const blocked = rejectCrossSiteAuthMutation(req);
  if (blocked) return blocked;

  const session = await getSession();
  session.destroy();
  return NextResponse.json({ ok: true });
}