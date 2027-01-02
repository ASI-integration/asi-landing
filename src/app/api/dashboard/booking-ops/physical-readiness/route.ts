import { supabase } from '@/lib/supabase';
import { approvalTarget, type LifecycleState } from '@/lib/booking-ops/lifecycle-autopilot';
import { NextResponse } from 'next/server';
import { requireCrmOperatorSession, requireOpsAdminSession } from '@/lib/crm/api-auth';
import {
  approveFinalPhysicalReadiness,
  createMaintenanceTicket,
  createPhysicalCoordinationDraft,
  ensurePhysicalTasks,
  getPhysicalReadiness,
  recomputePhysicalReadiness,
  updateCleaningTask,
  updateLinenTask,
  updateMaintenanceTicket,
  updateSuppliesTask,
} from '@/lib/booking-ops/physical-readiness-execution';
import { emitPhysicalLifecycle } from '@/lib/booking-ops/lifecycle-entry-adapter';
import { requireBookingOpsApiAccess } from '../access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACTIONS = new Set([
  'ensure_tasks', 'recompute', 'update_cleaning', 'update_linen', 'update_supplies',
  'create_maintenance', 'update_maintenance', 'create_draft', 'final_approval',
]);
function text(value: unknown): string { return String(value ?? '').trim(); }

async function withInspection<T>(bookingId: string, readiness: T) {
  if (!readiness) return readiness;
  const { data, error } = await supabase.from('booking_ops_autopilot_states')
    .select('state').eq('booking_id',bookingId).maybeSingle();
  if (error) throw new Error('Не удалось проверить осмотр.');
  const state = data?.state as LifecycleState | undefined;
  const last = state && [...state.tasks].reverse().find(t => t.role === 'inspector' && !t.key.endsWith(':checkout:inspector'));
  const currentInspectionKey = state && last ? approvalTarget(state,bookingId,last.key) : null;
  return { ...readiness, currentInspectionKey };
}

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await requireCrmOperatorSession();
  if ('error' in auth) return auth.error;
  const bookingId = text(new URL(req.url).searchParams.get('bookingId'));
  const access = await requireBookingOpsApiAccess(auth.session, bookingId);
  if (!access.ok) return access.response;
  const expectedScope = { accountId: access.accountId, propertyId: access.propertyId };
  try {
    const readiness = await getPhysicalReadiness(access.bookingId, expectedScope);
    return NextResponse.json({ ok: true, readiness: await withInspection(access.bookingId, readiness) });
  } catch (error) {
    return NextResponse.json({ ok: false, message: error instanceof Error ? error.message : 'Не удалось получить физическую готовность.' }, { status: 400 });
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await requireOpsAdminSession();
  if ('error' in auth) return auth.error;
  let body: Record<string, unknown>;
  try { body = await req.json() as Record<string, unknown>; }
  catch { return NextResponse.json({ ok: false, message: 'Некорректный JSON.' }, { status: 400 }); }
  const bookingId = text(body.bookingId ?? body.booking_id);
  const action = text(body.action);
  if (!ACTIONS.has(action)) return NextResponse.json({ ok: false, message: 'Недопустимое действие.' }, { status: 400 });
  const access = await requireBookingOpsApiAccess(auth.session, bookingId);
  if (!access.ok) return access.response;
  const expectedScope = { accountId: access.accountId, propertyId: access.propertyId };
  try {
    if (action === 'final_approval') {
      if (typeof body.taskKey !== 'string' || !body.taskKey.trim() || body.taskKey.length > 300) {
        return NextResponse.json({ok:false, message:'Выберите текущий осмотр.'}, {status:409});
      }
      try {
        const readiness = await approveFinalPhysicalReadiness(access.bookingId, auth.session.email ?? auth.session.userId, expectedScope, body.taskKey);
        return NextResponse.json({ok:true,readiness:{...readiness,currentInspectionKey:null}});
      } catch (error) {
        const reason=error instanceof Error ? error.message : '';
        const status=reason==='approval_conflict' ? 409 : reason==='booking_scope_mismatch' ? 403 : 503;
        return NextResponse.json({ok:false,message:'Обновите данные осмотра и проверьте статус подтверждения.'},{status});
      }
    }
    const readiness = await runAction(action, access.bookingId, body, auth.session.email ?? 'Оператор', expectedScope);
    const eventBody = action === 'create_maintenance' && readiness && 'createdTicketId' in readiness
      ? { ...body, ticketId: readiness.createdTicketId } : body;
    await emitPhysicalLifecycle({ bookingId: access.bookingId, expectedScope, action, actorId: auth.session.email ?? auth.session.userId ?? null, body: eventBody });
    return NextResponse.json({ ok: true, readiness: await withInspection(access.bookingId, readiness) });
  } catch (error) {
    return NextResponse.json({ ok: false, message: error instanceof Error ? error.message : 'Действие не выполнено.' }, { status: 400 });
  }
}

function runAction(action: string, bookingId: string, body: Record<string, unknown>, operator: string, expectedScope: { accountId: string; propertyId: string }) {
  switch (action) {
    case 'ensure_tasks': return ensurePhysicalTasks(bookingId, expectedScope);
    case 'recompute': return recomputePhysicalReadiness(bookingId, expectedScope);
    case 'update_cleaning': return updateCleaningTask(bookingId, body, expectedScope);
    case 'update_linen': return updateLinenTask(bookingId, body, expectedScope);
    case 'update_supplies': return updateSuppliesTask(bookingId, body, expectedScope);
    case 'create_maintenance': return createMaintenanceTicket(bookingId, body, expectedScope);
    case 'update_maintenance': return updateMaintenanceTicket(bookingId, body, expectedScope);
    case 'create_draft': return createPhysicalCoordinationDraft(bookingId, { ...body, createdBy: operator }, expectedScope);
    default: return Promise.reject(new Error('action_invalid'));
  }
}
