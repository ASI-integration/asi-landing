import { NextResponse } from 'next/server';
import { RU_UNIFIED_TITLE, RU_UNIFIED_DESCRIPTION, RU_UNIFIED_PENDING, RU_UNIFIED_PLAN_CODE } from '@/lib/ru-commercial-pilot/unified-plan';

import { readRuUnifiedTariff } from '@/lib/ru-commercial-pilot/unified-tariff';

export const dynamic = 'force-dynamic';

export async function POST(): Promise<NextResponse> {
  const tariff = readRuUnifiedTariff();
  return NextResponse.json(
    {
      status: 'disabled',
      service: RU_UNIFIED_TITLE,
      description: RU_UNIFIED_DESCRIPTION,
      planCode: RU_UNIFIED_PLAN_CODE,
      amountRub: tariff ? tariff.amountMinor / 100 : null,
      amountMinor: tariff?.amountMinor ?? null,
      currency: tariff?.currency ?? null,
      periodDays: tariff?.periodDays ?? null,
      message: RU_UNIFIED_PENDING,
    },
    { status: 503 }
  );
}
