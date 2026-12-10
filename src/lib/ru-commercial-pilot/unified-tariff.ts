/** Server-only tariff configuration, expressed in kopecks per agreed order.
 * No default amount, no fallback to the historical communications tariff.
 * A valid tariff is not permission to issue orders or collect payments. */
export type RuUnifiedTariff = Readonly<{ amountMinor: number; currency: 'RUB'; periodDays: number }>;

export function readRuUnifiedTariff(env: {
  ASI_RU_UNIFIED_AMOUNT_MINOR?: string;
  ASI_RU_UNIFIED_PERIOD_DAYS?: string;
} = {
  ASI_RU_UNIFIED_AMOUNT_MINOR: process.env.ASI_RU_UNIFIED_AMOUNT_MINOR,
  ASI_RU_UNIFIED_PERIOD_DAYS: process.env.ASI_RU_UNIFIED_PERIOD_DAYS,
}): RuUnifiedTariff | null {
  const amount = env.ASI_RU_UNIFIED_AMOUNT_MINOR ?? '';
  const period = env.ASI_RU_UNIFIED_PERIOD_DAYS ?? '';
  if (!/^[1-9]\d{0,15}$/.test(amount) || !/^[1-9]\d{0,2}$/.test(period)) return null;
  const amountMinor = Number(amount), periodDays = Number(period);
  if (!Number.isSafeInteger(amountMinor) || !Number.isSafeInteger(periodDays) || periodDays > 366) return null;
  return Object.freeze({ amountMinor, currency: 'RUB', periodDays });
}

export function formatRuUnifiedTariff(tariff: RuUnifiedTariff | null): string {
  if (!tariff) return 'По согласованному тарифу';
  const whole = Math.floor(tariff.amountMinor / 100);
  const fraction = String(tariff.amountMinor % 100).padStart(2, '0');
  return whole.toLocaleString('ru-RU') + (fraction === '00' ? '' : ',' + fraction) + ' ₽ / ' + tariff.periodDays + ' дн.';
}
