import { NextResponse } from 'next/server';

/**
 * Blocks cross-site browser POSTs to cookie-bound auth mutations (SameSite=None perimeter).
 * Server-to-server calls without Origin/Sec-Fetch-Site still pass (tests, health checks).
 */
export function rejectCrossSiteAuthMutation(req: Request): NextResponse | null {
  const origin = req.headers.get('origin');
  const expected = new URL(req.url).origin;
  const fetchSite = (req.headers.get('sec-fetch-site') || '').toLowerCase();

  if (origin && origin !== expected) {
    return NextResponse.json(
      { ok: false, error: 'CROSS_SITE_FORBIDDEN', message: 'Запрос отклонён.' },
      { status: 403 },
    );
  }
  if (fetchSite && fetchSite !== 'same-origin') {
    return NextResponse.json(
      { ok: false, error: 'CROSS_SITE_FORBIDDEN', message: 'Запрос отклонён.' },
      { status: 403 },
    );
  }
  return null;
}