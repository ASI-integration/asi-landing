import { NextResponse } from 'next/server';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { firstOwnerAccount, readOwnerPilot, requireOwnerProperty } from '@/lib/cabinet/owner-scope';
import { requirePropertyPermission } from '@/lib/booking-ops/property-role-access';
import { connectionPropertyId } from '@/lib/rental-connect/identity';
import { supabase } from '@/lib/supabase';
import { parseConnectionInput } from '@/lib/rental-connect/model';
import { ConnectionValidationError, readConnection, saveConnection } from '@/lib/rental-connect/service';
import { LEGAL_ACCEPTANCE_REQUIRED_CODE, hasCurrentRuLegalAcceptance } from '@/lib/ru-legal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function requireOwner() {
  const auth = await requireCabinetSession();
  if ('error' in auth) return auth;
  const primary = await firstOwnerAccount(auth.session.userId);
  if (primary) return { accountId: primary, actorId: auth.session.userId };
  const { data, error } = await supabase.from('account_members').select('account_id')
    .eq('user_id', auth.session.userId).eq('role', 'manager')
    .order('created_at', { ascending: true }).order('account_id').limit(1).maybeSingle();
  if (error) return { error: NextResponse.json({ message: 'Не удалось загрузить кабинет. Попробуйте ещё раз.' }, { status: 503 }) };
  if (!data) return { error: NextResponse.json({ message: 'Подключение доступно владельцу или управляющему объекта.' }, { status: 403 }) };
  return { accountId: data.account_id as string, actorId: auth.session.userId };
}

function slotFrom(req?:Request):string|undefined {
  const slot=req?new URL(req.url).searchParams.get('slot'):null;
  if(slot!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(slot))throw new ConnectionValidationError('Некорректный объект.');
  return slot?.toLowerCase();
}
type Scope = { actorId: string; accountId: string };
const denied = () => NextResponse.json({ message: 'Не удалось подтвердить доступ к объекту.' }, { status: 403 });

// The setup flow also echoes pilot data on save and on actions. Do not pass an
// account-wide state or report through any of those responses.
async function connectionResponse(scope: Scope, slot: string | undefined, result: Awaited<ReturnType<typeof readConnection>>, created = false) {
  const { accountId, actorId: userId } = scope;
  const propertyId = connectionPropertyId(accountId, slot);
  const slots = [];
  let role;
  for (const item of result.slots) {
    if (item.step < 3) { slots.push(item); continue; }
    const id = connectionPropertyId(accountId, item.slot ?? undefined);
    try {
      const current = await requirePropertyPermission({ userId, accountId, propertyId: id }, 'manage_property');
      if (id === propertyId) role = current;
      slots.push(item);
    } catch { /* No label for an unassigned property. */ }
  }
  const options = { headers: { 'Cache-Control': 'private, no-store' } };
  if (result.draft.step < 3) {
    return NextResponse.json({ ok: true, slots, draft: result.draft, readiness: null, pilotStatus: null }, options);
  }
  if (result.propertyId !== propertyId) return denied();
  if (!role) {
    // Saving a new intake does not grant access or prove readiness.
    if (!created) return denied();
    return NextResponse.json({ ok: true, slots, draft: { step: 3 }, readiness: null, pilotStatus: null }, options);
  }
  const pilot = role === 'owner' ? await readOwnerPilot(userId, accountId, propertyId) : null;
  return NextResponse.json({
    ok: true, slots, draft: result.draft, propertyId, readiness: result.readiness,
    pilotStatus: pilot?.status ?? null, pilotEndsAt: pilot?.pilot_ends_at ?? null, report: pilot?.report ?? null,
  }, options);
}

export async function GET(req:Request) {
  try {
    const auth = await requireOwner();
    if ('error' in auth) return auth.error;
    const slot = slotFrom(req);
    return await connectionResponse(auth, slot, await readConnection(auth.accountId, slot));
  } catch (error) {
    if(error instanceof ConnectionValidationError)return NextResponse.json({message:error.message},{status:400});
    return NextResponse.json({ message: 'Не удалось загрузить подключение. Попробуйте ещё раз.' }, { status: 503 });
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireOwner();
    if ('error' in auth) return auth.error;
    if (!(await hasCurrentRuLegalAcceptance(auth.accountId))) {
      return NextResponse.json(
        { ok: false, code: LEGAL_ACCEPTANCE_REQUIRED_CODE },
        { status: 428 },
      );
    }
    const slot = slotFrom(req);
    const propertyId = connectionPropertyId(auth.accountId, slot);
    const raw=await req.json().catch(()=>null);
    if(raw&&typeof raw==='object'&&'action' in raw){
      const {OWNER_PILOT_ACTIONS,runOwnerPilotAction}=await import('@/lib/rental-connect/pilot-actions');
      if(Object.keys(raw).length!==1||!OWNER_PILOT_ACTIONS.includes(raw.action))
        return NextResponse.json({message:'Недопустимое действие.'},{status:400});
      try {
        await requireOwnerProperty(auth.actorId, auth.accountId, propertyId);
        return await connectionResponse(auth, slot, await runOwnerPilotAction(auth.accountId, slot, raw.action));
      }
      catch{return NextResponse.json({message:'Проверка готовности, срок пилота или оплаченный доступ не подтверждены.'},{status:409});}
    }
    let input;
    try { input = parseConnectionInput(raw); } catch (error) {
      return NextResponse.json({ message: error instanceof Error ? error.message : 'Некорректные данные.' }, { status: 400 });
    }
    const existing = await supabase.from('properties').select('account_id').eq('id', propertyId).maybeSingle();
    if (existing.error) throw new Error('property_unavailable');
    if (existing.data) {
      if (existing.data.account_id !== auth.accountId) return denied();
      try {
        await requirePropertyPermission({ userId: auth.actorId, accountId: auth.accountId, propertyId }, 'manage_property');
      } catch { return denied(); }
    }
    const saved = await saveConnection(auth.accountId, auth.actorId, input.step, input.values, slot);
    return await connectionResponse(auth, slot, saved, !existing.data && input.step === 2);
  } catch (error) {
    if (error instanceof ConnectionValidationError) return NextResponse.json({ message: error.message }, { status: 400 });
    return NextResponse.json({ message: 'Не удалось сохранить шаг. Данные на экране сохранены — попробуйте ещё раз.' }, { status: 503 });
  }
}
