'use client';

import { telegramSupportBotUrl } from '@/config/telegramBots';

type OnboardingNonRentalDemoPanelProps = {
  selectedPlanLabel: string;
  demoMailto: string;
};

/**
 * Legacy international 7-day trial presentation — kept for `/connect` on non-RU hosts.
 * Not shown on `/ru/connect` (rental onboarding).
 */
export function OnboardingNonRentalDemoPanel({
  selectedPlanLabel,
  demoMailto,
}: OnboardingNonRentalDemoPanelProps) {
  return (
    <>
      <p className="mt-2 text-slate-600">
        Вы выбрали тариф <span className="font-semibold text-slate-900">{selectedPlanLabel}</span>. После
        регистрации вы получите доступ к кабинету и сможете подключить каналы.
      </p>

      <div className="mt-6 grid sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-900">Тариф</p>
          <p className="mt-1 text-sm text-slate-600">{selectedPlanLabel}</p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-900">Пробный период</p>
          <p className="mt-1 text-sm text-slate-600">7 дней</p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <p className="text-sm font-medium text-slate-900">После теста</p>
          <p className="mt-1 text-sm text-slate-600">Выберите формат в личном кабинете</p>
        </div>
      </div>
    </>
  );
}

export function OnboardingNonRentalGoogleFallback({
  demoMailto,
}: {
  demoMailto: string;
}) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-slate-600">
        Вход через Google сейчас недоступен. Вы всё равно можете начать тест: зарегистрируйтесь по email или
        напишите нам.
      </p>
      <a
        href={telegramSupportBotUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="flex w-full items-center justify-center px-5 py-3 rounded-xl bg-slate-900 text-white font-semibold hover:bg-slate-800"
      >
        Написать в Telegram
      </a>
      <a
        href={demoMailto}
        className="flex w-full items-center justify-center px-5 py-3 rounded-xl border border-slate-900 text-slate-900 font-semibold hover:bg-slate-50"
      >
        Запросить доступ по email
      </a>
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
        <p className="text-xs font-semibold text-slate-700">Другие способы</p>
        <p className="mt-1 text-xs text-slate-600">
          Яндекс ID и VK ID пока не включены для входа. Можно использовать email или Telegram.
        </p>
      </div>
      <div className="pt-1 text-center">
        <a
          href="/ru/contacts"
          className="text-sm text-slate-600 underline underline-offset-2 hover:text-slate-900 transition-colors"
        >
          Страница контактов
        </a>
      </div>
      <a href="#connect-email" className="block text-center text-sm text-slate-600 underline hover:text-slate-900">
        Или продолжить с паролем →
      </a>
    </div>
  );
}