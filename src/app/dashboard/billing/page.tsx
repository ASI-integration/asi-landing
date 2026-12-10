import { UnifiedOrderPanel } from './UnifiedOrderPanel';
import { RU_UNIFIED_TITLE, RU_UNIFIED_DESCRIPTION, RU_UNIFIED_PENDING } from '@/lib/ru-commercial-pilot/unified-plan';

import { formatRuUnifiedTariff, readRuUnifiedTariff } from '@/lib/ru-commercial-pilot/unified-tariff';

export const dynamic = 'force-dynamic';

export default function BillingPage() {
  const tariff = readRuUnifiedTariff();
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Оплата
        </h1>
        <p className="mt-1 text-slate-600">
          Единая подписка на четыре продукта после пилота.
        </p>
      </header>

      <div className="bg-white rounded-lg shadow-sm p-6 max-w-md">
        <p className="text-sm font-semibold text-slate-900">
          {RU_UNIFIED_TITLE}
        </p>
        <p className="mt-2 text-slate-600">
          {RU_UNIFIED_DESCRIPTION}
        </p>
        <p className="mt-4 mb-4 text-2xl font-bold text-slate-900">
          {formatRuUnifiedTariff(tariff)}
        </p>
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-relaxed text-amber-900">
          {RU_UNIFIED_PENDING}
        </div>
        <UnifiedOrderPanel />
      </div>
    </div>
  );
}
