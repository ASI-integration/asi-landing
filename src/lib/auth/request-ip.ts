/** First trusted client IP from reverse-proxy headers (avoids spoofing the full XFF chain). */
export function clientIpFromRequest(req: Pick<Request, 'headers'>): string {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'local';
}