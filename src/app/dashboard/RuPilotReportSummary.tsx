import type { RuCommercialPilotReport } from '@/lib/ru-commercial-pilot/lifecycle';

export function RuPilotReportSummary({ report, propertyName, showBilling = true }: { report: RuCommercialPilotReport; propertyName?: string; showBilling?: boolean }) {
  const values = [
    ['Созданные записи бронирования', report.metrics.bookingRecordsCreated],
    ['Новые диалоги с гостями', report.metrics.guestConversationsCreated],
    ['Реплики гостей', report.metrics.guestUserTurns],
    ['Реплики ассистента', report.metrics.guestAssistantTurns],
    ['Реплики оператора', report.metrics.guestOperatorTurns],
  ] as const;
  const date = (value: string) => new Date(value).toLocaleDateString('ru-RU', { timeZone: 'UTC' });
  return (
    <section className="bg-white rounded-xl border border-slate-200 p-7">
      <h2 className="text-xl font-bold text-slate-900">Итоговый отчёт 14-дневного пилота</h2>
      <p className="mt-1 text-sm text-slate-500">Объект: {propertyName ?? report.propertyId}. Период UTC: {date(report.windowStart)} — {date(report.windowEnd)} (конец не включён).</p>
      <dl className="mt-3 space-y-1 text-sm text-slate-700">
        {values.map(([label, count]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt>{label}</dt><dd>{count}</dd>
          </div>
        ))}
      </dl>
      {showBilling && <a href="/dashboard/billing" className="mt-4 inline-block text-sm font-medium underline">Условия единой подписки и оформление</a>}
      <p className="mt-3 text-xs text-slate-500">Учтены записи, созданные в системе за период. Это не подтверждение доставки сообщений, выручки или полноты подключений.</p>
    </section>
  );
}
