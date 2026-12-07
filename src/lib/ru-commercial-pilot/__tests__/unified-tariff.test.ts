import { afterEach, describe, expect, it, vi } from 'vitest';
import { readRuUnifiedTariff, formatRuUnifiedTariff } from '../unified-tariff';
import { POST } from '@/app/api/payments/create/route';

afterEach(() => vi.unstubAllEnvs());

describe('server configured unified tariff (no payment side effects)', () => {
  it('returns no invented amount or period when settings are absent', () => {
    expect(readRuUnifiedTariff({})).toBeNull();
    expect(formatRuUnifiedTariff(null)).toBe('По согласованному тарифу');
  });
  it('preserves integer minor units and period from the approved configuration', () => {
    const tariff = readRuUnifiedTariff({ASI_RU_UNIFIED_AMOUNT_MINOR:'123456',ASI_RU_UNIFIED_PERIOD_DAYS:'30'});
    expect(tariff).toEqual({amountMinor:123456,currency:'RUB',periodDays:30});
    expect(formatRuUnifiedTariff(tariff)).toContain(',56 ₽ / 30');
  });
  it.each(['0','-1','1e5','12.34',' 1000','0100','9007199254740992'])('rejects invalid minor units %s', value => {
    expect(readRuUnifiedTariff({ASI_RU_UNIFIED_AMOUNT_MINOR:value,ASI_RU_UNIFIED_PERIOD_DAYS:'30'})).toBeNull();
  });
  it.each(['0','-1','30.5','367','1e2',''])('rejects invalid period %s', value => {
    expect(readRuUnifiedTariff({ASI_RU_UNIFIED_AMOUNT_MINOR:'123456',ASI_RU_UNIFIED_PERIOD_DAYS:value})).toBeNull();
  });
  it('exposes configured tariff without activating checkout or taking payment', async () => {
    vi.stubEnv('ASI_RU_UNIFIED_AMOUNT_MINOR','123456');
    vi.stubEnv('ASI_RU_UNIFIED_PERIOD_DAYS','30');
    const response = await POST();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({status:'disabled',planCode:'asi_global_unified_v1',amountMinor:123456,amountRub:1234.56,currency:'RUB',periodDays:30});
  });
  it('fails closed without both settings', async () => {
    vi.stubEnv('ASI_RU_UNIFIED_AMOUNT_MINOR','');
    vi.stubEnv('ASI_RU_UNIFIED_PERIOD_DAYS','30');
    const response = await POST();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({status:'disabled',amountRub:null,amountMinor:null,periodDays:null});
  });
});
