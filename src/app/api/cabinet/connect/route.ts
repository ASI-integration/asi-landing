import { NextResponse } from 'next/server';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { supabase } from '@/lib/supabase';
import { parseConnectionInput } from '@/lib/rental-connect/model';
import { ConnectionValidationError, readConnection, saveConnection } from '@/lib/rental-connect/service';
import { LEGAL_ACCEPTANCE_REQUIRED_CODE, hasCurrentRuLegalAcceptance } from '@/lib/ru-legal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function requireOwner() {
  const auth = await requireCabinetSession();
  if ('error' in auth) return auth;
  const { data, error } = await supabase.from('account_members').select('account_id')
    .eq('user_id', auth.session.userId).in('role', ['owner', 'manager'])
    .order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (error) return { error: NextResponse.json({ message: 'Не удалось загрузить кабинет. Попробуйте ещё раз.' }, { status: 503 }) };
  if (!data) return { error: NextResponse.json({ message: 'Подключение доступно владельцу или управляющему объекта.' }, { status: 403 }) };
  return { accountId: data.account_id as string, actorId: auth.session.userId };
}

function slotFrom(req?:Request):string|undefined {
  const slot=req?new URL(req.url).searchParams.get('slot'):null;
  if(slot!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(slot))throw new ConnectionValidationError('Некорректный объект.');
  return slot?.toLowerCase();
}
export async function GET(req?:Request) {
  try {
    const auth = await requireOwner();
    if ('error' in auth) return auth.error;
    return NextResponse.json({ ok: true, ...await readConnection(auth.accountId,slotFrom(req)) });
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
    const raw=await req.json().catch(()=>null);
    if(raw&&typeof raw==='object'&&'action' in raw){
      const {OWNER_PILOT_ACTIONS,runOwnerPilotAction}=await import('@/lib/rental-connect/pilot-actions');
      if(Object.keys(raw).length!==1||!OWNER_PILOT_ACTIONS.includes(raw.action))
        return NextResponse.json({message:'Недопустимое действие.'},{status:400});
      try{return NextResponse.json({ok:true,...await runOwnerPilotAction(auth.accountId,slotFrom(req),raw.action)});}
      catch{return NextResponse.json({message:'Проверка готовности, срок пилота или оплаченный доступ не подтверждены.'},{status:409});}
    }
    let input;
    try { input = parseConnectionInput(raw); } catch (error) {
      return NextResponse.json({ message: error instanceof Error ? error.message : 'Некорректные данные.' }, { status: 400 });
    }
    return NextResponse.json({ ok: true, ...await saveConnection(auth.accountId, auth.actorId, input.step, input.values,slotFrom(req)) });
  } catch (error) {
    if (error instanceof ConnectionValidationError) return NextResponse.json({ message: error.message }, { status: 400 });
    return NextResponse.json({ message: 'Не удалось сохранить шаг. Данные на экране сохранены — попробуйте ещё раз.' }, { status: 503 });
  }
}
