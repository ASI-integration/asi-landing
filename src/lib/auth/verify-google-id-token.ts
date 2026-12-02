import { OAuth2Client } from 'google-auth-library';
import type { GoogleProfile } from '@/lib/auth/google-oauth';

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleProfile> {
  const clientId = process.env.GOOGLE_CLIENT_ID || process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) throw new Error('google_not_configured');
  const client = new OAuth2Client(clientId);
  const ticket = await client.verifyIdToken({ idToken, audience: clientId });
  const payload = ticket.getPayload();
  const aud = payload?.aud;
  if (aud && aud !== clientId) throw new Error('google_audience_mismatch');
  const sub = (payload?.sub || '').trim();
  const email = payload?.email?.trim().toLowerCase();
  if (!sub || !email) throw new Error('google_profile_incomplete');
  return {
    sub,
    email,
    emailVerified: payload?.email_verified === true,
  };
}