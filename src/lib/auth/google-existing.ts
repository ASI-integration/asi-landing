import type { TokenPayload } from 'google-auth-library';
import { resolveAccountIdForUser } from '@/lib/accounts';

// /login only. The existing Google verifier has already checked the token.
// The application has no Google subject mapping. Do not enrol, merge users,
// assign roles or create a missing workspace as a side effect of signing in.
export async function existingGoogleAccount(
  payload: TokenPayload | undefined,
  clientId: string,
  existing: { id: string; email: string } | null,
) {
  const email = payload?.email?.toLowerCase();
  if (!existing?.id || !email || existing.email !== email || !payload?.sub ||
      payload.aud !== clientId || payload.email_verified !== true) return false;
  // Google is not authoritative for an ordinary third-party mailbox.
  if (!email.endsWith('@gmail.com') && !payload.hd?.trim()) return false;
  const accountId = await resolveAccountIdForUser(existing.id);
  return !!accountId && accountId !== 'legacy';
}
