import { supabase } from '@/lib/supabase';
import { evaluatePropertyPermission, requirePropertyPermission } from '@/lib/booking-ops/property-role-access';
import { isPilotReportForState, RU_COMMERCIAL_PILOT_STATUSES } from '@/lib/ru-commercial-pilot/lifecycle';

export type OwnerProperty = {
  accountId: string;
  accountName: string;
  propertyId: string;
  name: string;
};

// Same deterministic default for the RU session, connection and subscription.
// A read-only property selection is never a change of billing destination.
export async function firstOwnerAccount(userId: string): Promise<string | null> {
  const { data, error } = await supabase.from('account_members').select('account_id')
    .eq('user_id', userId).eq('role', 'owner')
    .order('created_at', { ascending: true }).order('account_id').limit(1).maybeSingle();
  if (error) throw new Error('membership_unavailable');
  return data?.account_id ?? null;
}

// Start from the actor's explicit grants, never from all properties of an account.
// Page the grant set and keep property filters small enough for PostgREST.
export async function listOwnerProperties(userId: string, onlyAccount?: string): Promise<OwnerProperty[]> {
  const pageSize = 50;
  const items: OwnerProperty[] = [];
  const seen = new Set<string>();
  const workspaces = new Map<string, string | null>();
  let offset = 0;
  for (;;) {
    let query = supabase.from('property_access_grants').select('account_id,property_id,user_id,role', { count: 'exact' })
      .eq('user_id', userId).eq('role', 'owner');
    if (onlyAccount) query = query.eq('account_id', onlyAccount);
    const { data: grants, count, error } = await query.order('account_id').order('property_id')
      .range(offset, offset + pageSize - 1);
    if (error || !grants || typeof count !== 'number' || !Number.isSafeInteger(count) || offset + grants.length > count ||
        (!grants.length && offset < count)) throw new Error('assignments_unavailable');
    const groups = new Map<string, string[]>();
    for (const grant of grants) {
      const accountId = grant.account_id;
      const propertyId = grant.property_id;
      if ((onlyAccount && onlyAccount !== accountId) || grant.user_id !== userId || grant.role !== 'owner') {
        throw new Error('invalid_assignment');
      }
      if (!workspaces.has(accountId)) {
        const { data: member, error: failed } = await supabase.from('account_members')
          .select('account_id,user_id,role,accounts:account_id(id,name)')
          .eq('account_id', accountId).eq('user_id', userId).maybeSingle();
        if (failed) throw new Error('membership_unavailable');
        const account = member?.accounts as unknown as { id: string; name: string } | null;
        workspaces.set(accountId, member?.role === 'owner' && member.user_id === userId &&
          member.account_id === accountId && account && account.id === accountId ? account.name ?? '' : null);
      }
      if (workspaces.get(accountId) === null) continue;
      if (!evaluatePropertyPermission({
        userId, accountId, propertyId, accountRole: 'owner', grantRole: grant.role,
        grantAccountId: grant.account_id, grantPropertyId: grant.property_id, grantUserId: grant.user_id,
      }, 'view_owner_finance')) continue;
      if (seen.has(propertyId)) throw new Error('ambiguous_assignment');
      seen.add(propertyId);
      const group = groups.get(accountId) ?? [];
      group.push(propertyId);
      groups.set(accountId, group);
    }
    for (const [accountId, ids] of groups) {
      const { data: properties, error: failed, count: found } = await supabase.from('properties')
        .select('id,account_id,name', { count: 'exact' }).eq('account_id', accountId).in('id', ids).order('id');
      if (failed || !properties || found !== properties.length) throw new Error('properties_unavailable');
      for (const p of properties) {
        if (p.account_id !== accountId || !ids.includes(p.id)) throw new Error('invalid_property');
        items.push({ accountId, propertyId: p.id, name: p.name ?? '', accountName: workspaces.get(accountId)! });
      }
    }
    offset += grants.length;
    if (offset === count) return items;
  }
}

// Reuse the STR owner-only permission. Neither role nor user ID comes from the browser.
export async function requireOwnerProperty(userId: string, accountId: string, propertyId: string) {
  await requirePropertyPermission({ userId, accountId, propertyId }, 'view_owner_finance');
}

export async function readOwnerPilot(userId: string, accountId: string, propertyId: string) {
  await requireOwnerProperty(userId, accountId, propertyId);
  // A failure in lifecycle storage must not hide an otherwise valid assignment.
  const state = await import('@/lib/ru-commercial-pilot/repository')
    .then(({ createSupabaseRuCommercialPilotStore }) =>
      createSupabaseRuCommercialPilotStore().get(accountId, propertyId))
    .catch(() => null);
  await requireOwnerProperty(userId, accountId, propertyId);
  if (!state || state.accountId !== accountId || state.propertyId !== propertyId ||
      !RU_COMMERCIAL_PILOT_STATUSES.includes(state.status)) return null;
  const saved = ['report_ready', 'continued', 'stopped'].includes(state.status) &&
    isPilotReportForState(state, state.report) && Date.parse(state.report.generatedAt) <= Date.now()
    ? state.report : null;
  // Allow-list the projection even when the persisted JSON has additional fields.
  const report = saved && {
    version: saved.version, accountId, propertyId, windowStart: saved.windowStart, windowEnd: saved.windowEnd,
    generatedAt: saved.generatedAt, coverage: saved.coverage,
    metrics: {
      bookingRecordsCreated: saved.metrics.bookingRecordsCreated,
      guestConversationsCreated: saved.metrics.guestConversationsCreated,
      guestUserTurns: saved.metrics.guestUserTurns,
      guestAssistantTurns: saved.metrics.guestAssistantTurns,
      guestOperatorTurns: saved.metrics.guestOperatorTurns,
    },
  };
  return {
    accountId, propertyId, status: state.status,
    pilot_started_at: state.timestamps.pilotStartedAt?.toISOString() ?? null,
    pilot_ends_at: state.timestamps.pilotEndsAt?.toISOString() ?? null,
    report,
  };
}
