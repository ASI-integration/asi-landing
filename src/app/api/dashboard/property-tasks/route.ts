import { supabase } from '@/lib/supabase';
import { NextResponse } from 'next/server';
import { getSession, isSessionSecretConfigured } from '@/lib/auth';
import { requirePropertyPermission } from '@/lib/booking-ops/property-role-access';
import { shadowPostgrestRequest } from '@/lib/booking-ops/shadow-postgrest-jwt';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function trustedIdentity(request: Request) {
  if (!isSessionSecretConfigured()) throw new Error('unauthorized');
  const session = await getSession();
  if (!session.userId || !UUID.test(session.userId)) throw new Error('unauthorized');
  const url = new URL(request.url);
  const accountId = url.searchParams.get('accountId') ?? '';
  const propertyId = url.searchParams.get('propertyId') ?? '';
  if (![accountId, propertyId].every((v) => UUID.test(v))) throw new Error('invalid_scope');
  // Never accept role from cookies, request parameters or the browser.
  const appRole = await requirePropertyPermission(
    { userId: session.userId, accountId, propertyId }, 'perform_task',
  );
  return { userId: session.userId, accountId, propertyId, appRole };
}

// UnitWork owners already read visits through the server. ops_tasks is scoped
// by the globally unique property ID, with no account_id or work_kind in PAC01.
// Never retry a failed JWT request with higher privileges.
// Owner-only read model. The durable checkout event links the physical task of the
// NEXT stay to this departure, even if a later cleaning report replaces its payload.
async function ownerTasks(accountId: string, propertyId: string, visitId: string, visibleIds: string[]) {
  let next: { bookingId: string; taskId: string } | undefined;
  if (visitId) {
    const links = await supabase.from('booking_ops_domain_events')
      .select('booking_id,payload,processed_at,processing_error')
      .eq('object_id', propertyId).eq('source', 'checkout_trigger').eq('actor_type', 'system')
      .eq('event_type', 'turnover_cleaning_activated').eq('payload->>previousBookingId', visitId).limit(2);
    if (links.error || !links.data || links.data.length > 1) return null;
    const event = links.data[0];
    if (event) {
      const link = event.payload;
      if (!event.processed_at || event.processing_error !== null || !link ||
          link.previousBookingId !== visitId || link.nextBookingId !== event.booking_id ||
          event.booking_id === visitId || !UUID.test(event.booking_id) || !UUID.test(link.cleaningTaskId)) return null;
      const scoped = await supabase.from('booking_ops_records').select('id')
        .eq('account_id', accountId).eq('property_id', propertyId).eq('id', event.booking_id).maybeSingle();
      if (scoped.error || scoped.data?.id !== event.booking_id) return null;
      next = { bookingId: event.booking_id, taskId: link.cleaningTaskId };
    }
  }
  let query = supabase.from('ops_tasks')
    .select('id,property_id,reservation_id,title,task_status,assigned_to,created_at')
    .eq('property_id', propertyId);
  if (visitId) query = query.eq('reservation_id', visitId);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(50);
  if (error || !Array.isArray(data) || data.some(row =>
    row.property_id !== propertyId || (visitId && row.reservation_id !== visitId))) return null;
  const rows = data.map(({ id, title, task_status, assigned_to, created_at }) =>
    ({ id, title, task_status, assigned_to, created_at }));
  if (visibleIds.length) {
    // IDs come from the account + property filtered visit query above the call.
    const ids = next ? [...visibleIds, next.bookingId] : visibleIds;
    const [physical, work] = await Promise.all([
      supabase.from('booking_cleaning_tasks').select('id,booking_id,property_id,status,created_at')
        .eq('property_id', propertyId).in('booking_id', ids).limit(50),
      supabase.from('booking_ops_tasks').select('id,booking_ops_record_id,status,created_at')
        .eq('task_type', 'cleaning_needed').in('booking_ops_record_id', visibleIds)
        .order('created_at', { ascending: false }).limit(50),
    ]);
    if (physical.error || work.error || !physical.data || !work.data) return null;
    if (next && !physical.data.some(t => t.booking_id === next.bookingId && t.id === next.taskId)) return null;
    const seen = new Set<string>();
    for (const t of physical.data) {
      if (!ids.includes(t.booking_id) || t.property_id !== propertyId || seen.has(t.booking_id)) return null;
      seen.add(t.booking_id);
      rows.push({ id: 'cleaning:' + t.id, assigned_to: null, created_at: t.created_at,
        title: next?.bookingId === t.booking_id ? 'Уборка после выезда' : 'Уборка к заезду',
        task_status: 'cleaning_' + t.status });
    }
    // Planning (including the no-next-booking fallback) never certifies physical readiness.
    for (const t of work.data) {
      if (!visibleIds.includes(t.booking_ops_record_id)) return null;
      rows.push({ id: 'plan:' + t.id, assigned_to: null, created_at: t.created_at,
        title: 'Организовать уборку', task_status: 'plan_' + t.status });
    }
  }
  return rows.sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id))
    .slice(0, 50).map(({ id, title, task_status, assigned_to }) => ({ id, title, task_status, assigned_to }));
}

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const identity = await trustedIdentity(request);
    const visitId = new URL(request.url).searchParams.get('bookingOpsRecordId');
    if (visitId && !UUID.test(visitId)) return NextResponse.json({ ok: false }, { status: 400 });
    // A missing visit parameter denotes the existing shadow API, not UnitWork.
    const ownerView = visitId !== null && identity.appRole === 'owner';
    let tasks: unknown;
    if (!ownerView) {
      const params = new URLSearchParams({
        select: 'id,property_id,task_type,work_kind,task_status,title,description,due_at,assigned_to,resolved_at',
        property_id: 'eq.' + identity.propertyId,
        order: 'created_at.desc',
        limit: '50',
      });
      if (visitId) params.set('reservation_id', 'eq.' + visitId);
      const response = await shadowPostgrestRequest(identity, '/rest/v1/ops_tasks?' + params);
      if (!response.ok) return NextResponse.json({ ok: false, error: 'shadow_task_lookup_failed' }, { status: 503 });
      tasks = await response.json();
    }
    if (visitId === null) return NextResponse.json({ ok: true, tasks });
    // Allow a manager to select the same scoped four-field summaries without a handoff.
    // A missing parameter preserves the original tasks-only response.
    if (visitId === '' && identity.appRole !== 'operator') {
      if (!ownerView) await requirePropertyPermission(identity, 'manage_property');
      const visits = await supabase.from('booking_ops_records')
        .select('id,normalized_status,check_in_at,check_out_at')
        .eq('account_id', identity.accountId).eq('property_id', identity.propertyId)
        .in('normalized_status', ['confirmed', 'checked_in', 'checked_out'])
        .order('check_in_at', { ascending: false }).order('id').limit(51);
      if (visits.error || !visits.data) return NextResponse.json({ ok: false }, { status: 503 });
      if (ownerView) {
        tasks = await ownerTasks(identity.accountId, identity.propertyId, visitId, visits.data.slice(0, 50).map(v => v.id));
        if (!tasks) return NextResponse.json({ ok: false, error: 'task_lookup_failed' }, { status: 503 });
        if (await requirePropertyPermission(identity, 'manage_property') !== 'owner') throw new Error('access_denied');
      }
      return NextResponse.json({ ok: true, role: identity.appRole, visit: null, tasks,
        visits: visits.data.slice(0, 50), more: visits.data.length > 50 },
      { headers: { 'Cache-Control': 'private, no-store' } });
    }
    let visit = null;
    if (visitId && identity.appRole !== 'operator') {
      if (!ownerView) await requirePropertyPermission(identity, 'manage_property');
      const result = await supabase.from('booking_ops_records')
        .select('id,normalized_status,check_in_at,check_out_at').eq('id', visitId)
        .eq('account_id', identity.accountId).eq('property_id', identity.propertyId).maybeSingle();
      if (result.error || !result.data) return NextResponse.json({ ok: false }, { status: result.error ? 503 : 404 });
      visit = result.data;
    }
    if (ownerView) {
      tasks = await ownerTasks(identity.accountId, identity.propertyId, visitId, [visitId]);
      if (!tasks) return NextResponse.json({ ok: false, error: 'task_lookup_failed' }, { status: 503 });
      if (await requirePropertyPermission(identity, 'manage_property') !== 'owner') throw new Error('access_denied');
    }
    return NextResponse.json({ ok: true, tasks, role: identity.appRole, visit }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    return NextResponse.json({ ok: false, error: reason === 'unauthorized' ? reason : 'access_denied' },
      { status: reason === 'unauthorized' ? 401 : 403 });
  }
}

/** The caller cannot select new status/assignment; only complete an assigned task. */
export async function PATCH(request: Request): Promise<NextResponse> {
  try {
    const identity = await trustedIdentity(request);
    const taskId = new URL(request.url).searchParams.get('taskId') ?? '';
    if (!UUID.test(taskId)) return NextResponse.json({ ok: false, error: 'invalid_task_id' }, { status: 400 });
    const params = new URLSearchParams({
      id: 'eq.' + taskId, property_id: 'eq.' + identity.propertyId,
      select: 'id,task_status,resolved_at',
    });
    const now = new Date().toISOString();
    const response = await shadowPostgrestRequest(identity, '/rest/v1/ops_tasks?' + params, {
      method: 'PATCH',
      body: JSON.stringify({ task_status: 'resolved', resolved_at: now, updated_at: now }),
    });
    if (!response.ok) return NextResponse.json({ ok: false, error: 'shadow_task_update_denied' }, { status: 403 });
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length !== 1) {
      return NextResponse.json({ ok: false, error: 'task_not_found_or_not_assigned' }, { status: 404 });
    }
    return NextResponse.json({ ok: true, task: rows[0] });
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    return NextResponse.json({ ok: false, error: reason === 'unauthorized' ? reason : 'access_denied' },
      { status: reason === 'unauthorized' ? 401 : 403 });
  }
}
