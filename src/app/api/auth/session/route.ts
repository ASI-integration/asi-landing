import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { getSession, isSessionSecretConfigured } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { isCrmOperatorEmail, isOpsAdminEmail } from '@/lib/crm/access';
import { isDevelopmentOwnerEmail } from '@/lib/development/access';
import { getIsRuHost } from '@/lib/getIsRuHost';
import { firstOwnerAccount, listOwnerProperties, readOwnerPilot, type OwnerProperty } from '@/lib/cabinet/owner-scope';

const privateResponse = (body: unknown) =>
  NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });

const emptySessionPayload = { user: null, subscription: null, account: null, ruCommercialPilot: null };

// Existing local callers request the default session. App Router always supplies a Request.
export function GET(): Promise<NextResponse>;
export function GET(req: Request): Promise<NextResponse>;
export async function GET(req?: Request) {
  const cookieHeader = (await headers()).get('cookie') || '';
  if (!isSessionSecretConfigured()) {
    console.warn('[Session] SESSION_SECRET is not configured; returning empty session');
    return privateResponse(emptySessionPayload);
  }

  let session: Awaited<ReturnType<typeof getSession>>;
  try {
    session = await getSession();
  } catch (e) {
    console.warn('[Session] getSession failed; returning empty session', e);
    return privateResponse(emptySessionPayload);
  }
  console.info('[Session] request', {
    hasCookieHeader: Boolean(cookieHeader),
    cookieLen: cookieHeader.length,
    hasUserId: Boolean(session.userId),
  });
  if (!session.userId) {
    return privateResponse({ user: null, subscription: null, account: null, ruCommercialPilot: null });
  }

  const { data: sub } = await supabase
    .from('subscriptions')
    .select('status, trial_end, current_period_end')
    .eq('user_id', session.userId)
    .maybeSingle();

  let account: unknown = null;
  let ownerProperties: OwnerProperty[] | null | undefined;
  let selected: OwnerProperty | undefined;
  let ruCommercialPilot: Awaited<ReturnType<typeof readOwnerPilot>> = null;
  let primary: string | null = null;
  try {
    if (await getIsRuHost()) {
      primary = await firstOwnerAccount(session.userId);
      if (primary) {
        try {
          const assigned = await listOwnerProperties(session.userId);
          ownerProperties = assigned;
          const params = req && new URL(req.url).searchParams;
          const property = params?.getAll('pilotProperty') ?? [];
          const workspace = params?.getAll('accountId') ?? [];
          if (!property.length && !workspace.length) {
            selected = assigned.find(p => p.accountId === primary);
          } else if (property.length === 1 && workspace.length <= 1) {
            selected = assigned.find(p => p.propertyId === property[0] &&
              (!workspace.length || workspace[0] === p.accountId));
          }
        } catch {
          ownerProperties = null;
        }
      }
    }
    const target = selected?.accountId ?? primary;
    let lookup = supabase.from('account_members')
      .select('account_id, accounts:account_id ( id, name, plan_code, subscription_status, trial_started_at, trial_ends_at, lifecycle_status, card_verified_at, integration_started_at, integration_ready_at, billing_started_at )')
      .eq('user_id', session.userId);
    if (target) lookup = lookup.eq('account_id', target).eq('role', 'owner');
    const { data: membership, error } = await lookup.order('created_at', { ascending: true })
      .order('account_id').limit(1).maybeSingle();
    if (error || (target && membership?.account_id !== target)) throw new Error('membership_unavailable');
    const workspace = membership?.accounts as unknown as { id: string } | null;
    if (workspace && workspace.id !== membership?.account_id) throw new Error('workspace_mismatch');
    account = workspace ?? null;
    if (selected) {
      if (!workspace || workspace.id !== selected.accountId) throw new Error('workspace_unavailable');
      ruCommercialPilot = await readOwnerPilot(session.userId, selected.accountId, selected.propertyId);
    }
  } catch {
    // The authenticated user can still sign out. Never fall back to another property's pilot.
    ownerProperties = null;
    selected = undefined;
    ruCommercialPilot = null;
  }

  return privateResponse({
    user: { id: session.userId, email: session.email },
    subscription: sub,
    account,
    ruCommercialPilot,
    ownerProperties,
    selectedPropertyId: selected?.propertyId ?? null,
    primaryOwnerAccountId: primary,
    isCrmOperator: isCrmOperatorEmail(session.email),
    isOpsAdmin: isOpsAdminEmail(session.email),
    isDevelopmentOwner: isDevelopmentOwnerEmail(session.email),
  });
}
