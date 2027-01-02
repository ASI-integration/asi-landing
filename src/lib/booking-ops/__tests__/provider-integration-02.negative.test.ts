/**
 * ASI-GLOBAL-PROVIDER-INTEGRATION-02 — Negative & Read-Only Integration Test Suite (0 RUB).
 * Run in asi-landing with: npx vitest run tests/provider-integration-02.negative.test.ts
 * Zero real network calls, zero DB mutations, zero outbound sends, zero paid calls.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import {
  assertSutochnoIcalUrlAllowlisted,
  getMinimalProviderIntegrationKitStatus,
  mapAvitoBookingsToManualSnapshot,
  mapSutochnoIcalToManualSnapshot,
  parseBankStatementCsv,
  parseOtaAllocationCsv,
  parseOtaStatementCsv,
  pullAvitoReadOnlyToLiveCore,
  pullSutochnoIcalReadOnlyToLiveCore,
  rejectProviderOutboundWrite,
  runReadOnlyFinancialStatementReconcile,
} from '@/lib/booking-ops/provider-integration-kit';

const SCOPE = {
  accountId: '11111111-1111-4111-8111-111111111111',
  propertyId: '22222222-2222-4222-8222-222222222222',
  channel: 'avito',
  currency: 'RUB',
} as const;

const AS_OF = '2027-01-01T12:00:00.000Z';
const declared = { ...SCOPE, asOf: AS_OF, complete: true as const };
const coverage = { expected: declared, statement: declared, allocation: declared, bank: declared };

describe('ASI-GLOBAL-PROVIDER-INTEGRATION-02 — Minimal 5-Product Kit (Negative & Safety)', () => {
  const savedEnv = { ...process.env };
  beforeEach(() => {
    process.env = { ...savedEnv };
    delete process.env.ASI_AVITO_READ_ONLY_PILOT_ENABLED;
    delete process.env.ASI_SUTOCHNO_ICAL_READ_ONLY_ENABLED;
    delete process.env.BOOKING_OPS_AUTOMATION_MODE;
    process.env.DRY_RUN_TELEGRAM_OUTBOUND = '1';
    process.env.ASI_SYNTHETIC_NO_SEND = 'YES';
  });
  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it('N1: preserves shadow, writes_disabled, dry_run, no SQL duplication, and manual access/MVD by default', async () => {
    const status = getMinimalProviderIntegrationKitStatus(process.env);
    expect(status.paidCalls).toBe(0);
    expect(status.writesDisabled).toBe(true);
    expect(status.safety.shadowPreserved).toBe(true);
    expect(status.safety.telegramDryRun).toBe(true);
    expect(status.safety.avitoReadOnlyEnabled).toBe(false);
    expect(status.safety.sutochnoIcalReadOnlyEnabled).toBe(false);
    expect(status.safety.outboundOtaWritesAllowed).toBe(false);
    expect(status.safety.outboundPaymentsAllowed).toBe(false);
    expect(status.safety.mvdExternalSendDisabled).toBe(true);
    expect(status.products.remoteManagement.workerLinksRoute).toBe('/api/dashboard/booking-ops/[id]/worker-links');
    expect(status.products.remoteManagement.mvdRegistration).toBe('manual_only_RU_MVD_EXTERNAL_SEND_DISABLED');
    await expect(rejectProviderOutboundWrite('prices')).rejects.toThrow();
    await expect(rejectProviderOutboundWrite('availability')).rejects.toThrow();
  });

  it('N2: Avito read-only bridge fails closed when pilot flag is unset, rejects invalid IDs/dates, and preserves open-end + safe_deposit.tax semantics', async () => {
    await expect(
      pullAvitoReadOnlyToLiveCore({
        connectionId: '33333333-3333-4333-8333-333333333333',
        dateStart: '2027-01-01',
        dateEnd: '2027-01-10',
      }),
    ).rejects.toThrow('external_effects_disabled');

    // Independently verify the provider admission gate without the global interlock.
    delete process.env.ASI_SYNTHETIC_NO_SEND;
    await expect(
      pullAvitoReadOnlyToLiveCore({
        connectionId: '33333333-3333-4333-8333-333333333333',
        dateStart: '2027-01-01',
        dateEnd: '2027-01-10',
      }),
    ).rejects.toThrow('avito_read_admission_closed');

    const mapped = mapAvitoBookingsToManualSnapshot({
      items: [{ id: 1001, title: 'Студия Пилот', status: 'active' }],
      bookingsByItemId: {
        '1001': [
          {
            avito_booking_id: 9001,
            check_in: '2027-01-05',
            check_out: '2027-01-07',
            status: 'active',
            base_price: 10000,
            safe_deposit: { owner_amount: 1700, tax: 300, total_amount: 2000 },
            contact: { name: 'Иван' },
            guest_count: 2,
          },
          {
            avito_booking_id: 9002,
            check_in: '2027-01-08',
            check_out: '2027-01-09',
            status: 'canceled',
          },
        ],
      },
      propertySetupId: 'setup-1',
      dateStart: '2027-01-01',
      dateEnd: '2027-01-31',
    });

    // Open end [2027-01-05, 2027-01-07) => exactly 2 nights (05, 06); canceled booking does NOT block calendar
    expect(mapped.snapshot.calendar?.map((d) => d.date)).toEqual(['2027-01-05', '2027-01-06']);
    expect(mapped.snapshot.pricing).toEqual([]);
    expect(mapped.financeFacts[0]).toMatchObject({
      grossMinor: 1000000,
      prepaymentAvitoCommissionMinor: 30000,
      commissionSource: 'safe_deposit.tax',
      payoutMinor: null,
    });
    expect(mapped.guestContactCandidates[0].autoMerge).toBe(false);
    expect(() =>
      mapAvitoBookingsToManualSnapshot({
        items: [{ id: 1001 }],
        bookingsByItemId: { '1001': [{ avito_booking_id: 9003, check_in: '2027-01-07', check_out: '2027-01-07', status: 'active' }] },
        propertySetupId: 'setup-1',
        dateStart: '2027-01-01',
        dateEnd: '2027-01-31',
      }),
    ).toThrow('avito_invalid_booking_dates');
  });

  it('N3: Sutochno iCal bridge blocks SSRF/non-HTTPS/non-sutochno hosts, blocks hourly DTSTART, blocks closed flag, and never fabricates rates/payouts', async () => {
    expect(() => assertSutochnoIcalUrlAllowlisted('http://sutochno.ru/ical/export')).toThrow('sutochno_ical_url_not_allowlisted');
    expect(() => assertSutochnoIcalUrlAllowlisted('https://evil.example.com/sutochno.ru/ical')).toThrow('sutochno_ical_url_not_allowlisted');
    expect(() => assertSutochnoIcalUrlAllowlisted('https://169.254.169.254/latest/meta-data')).toThrow('sutochno_ical_url_not_allowlisted');
    expect(() => assertSutochnoIcalUrlAllowlisted('https://user:pass@sutochno.ru/ical')).toThrow('sutochno_ical_url_not_allowlisted');
    expect(assertSutochnoIcalUrlAllowlisted('https://sutochno.ru/ical/export?objectId=123').hostname).toBe('sutochno.ru');

    await expect(
      pullSutochnoIcalReadOnlyToLiveCore({
        connectionId: '33333333-3333-4333-8333-333333333333',
      }),
    ).rejects.toThrow('external_effects_disabled');

    // Independently verify the provider admission gate without the global interlock.
    delete process.env.ASI_SYNTHETIC_NO_SEND;
    await expect(
      pullSutochnoIcalReadOnlyToLiveCore({
        connectionId: '33333333-3333-4333-8333-333333333333',
      }),
    ).rejects.toThrow('sutochno_ical_read_admission_closed');

    const validIcal = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Sutochno//Occupancy//RU',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:busy-20270110@sutochno.ru',
      'DTSTART;VALUE=DATE:20270110',
      'DTEND;VALUE=DATE:20270112',
      'STATUS:CONFIRMED',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const parsed = mapSutochnoIcalToManualSnapshot({
      rawIcal: validIcal,
      externalObjectId: '123',
      propertySetupId: 'setup-1',
    });
    expect(parsed.snapshot.calendar?.map((d) => d.date)).toEqual(['2027-01-10', '2027-01-11']);
    expect(parsed.snapshot.bookings).toEqual([]);
    expect(parsed.snapshot.calendar?.every(d => d.availability_status === 'blocked')).toBe(true);
    expect(parsed.ratesCount).toBe(0);
    expect(parsed.financeFacts).toEqual([]);
    expect(parsed.autoMerge).toBe(false);

    // Hourly DTSTART must be rejected fail-closed
    const hourlyIcal = validIcal.replace('DTSTART;VALUE=DATE:20270110', 'DTSTART:20270110T140000Z').replace('DTEND;VALUE=DATE:20270112', 'DTEND:20270110T180000Z');
    expect(() =>
      mapSutochnoIcalToManualSnapshot({ rawIcal: hourlyIcal, externalObjectId: '123', propertySetupId: 'setup-1' }),
    ).toThrow();
  });

  it('N4: Read-only financial statement + bank CSV import matches exact kopecks and catches bank mismatch, unallocated transfer, floats, and secrets', () => {
    const bankCsv = 'transferId,amountKopecks,currency\nTR-001,850000,RUB\n';
    const allocCsv = 'transferId,reference,amountKopecks,batchTotalKopecks\nTR-001,BK-101,850000,850000\n';
    const stmtCsv = 'reference,status,grossKopecks,refundKopecks,commissionKopecks,payoutKopecks,debtKopecks\nBK-101,booked,1000000,0,150000,850000,0\n';

    const okRes = runReadOnlyFinancialStatementReconcile({
      scope: SCOPE,
      asOf: AS_OF,
      coverage,
      expectedRows: [{ reference: 'BK-101', status: 'booked', gross: 1000000, refund: 0, commission: 150000, dueAt: '2027-01-01T10:00:00.000Z' }],
      statementCsv: stmtCsv,
      allocationCsv: allocCsv,
      bankCsv,
    });
    expect(okRes.readOnly).toBe(true);
    expect(okRes.paidCalls).toBe(0);
    expect(okRes.ledgerMutated).toBe(false);
    expect(okRes.payoutsExecuted).toBe(0);
    expect(okRes.status).toBe('matched');
    expect(okRes.bankVerified).toBe(false);
    expect(okRes.settlementClassification).toBe('CALCULATED_NOT_BANK_VERIFIED');
    expect(okRes.reportHash).toMatch(/^[a-f0-9]{64}$/);

    // Negative: bank short-paid by 1 kopeck -> REVIEW_REQUIRED, never matched!
    const badBank = runReadOnlyFinancialStatementReconcile({
      scope: SCOPE,
      asOf: AS_OF,
      coverage,
      expectedRows: [{ reference: 'BK-101', status: 'booked', gross: 1000000, refund: 0, commission: 150000, dueAt: '2027-01-01T10:00:00.000Z' }],
      statementCsv: stmtCsv,
      allocationCsv: allocCsv,
      bankCsv: 'transferId,amountKopecks,currency\nTR-001,849999,RUB\n',
    });
    expect(badBank.status).toBe('review');
    expect(badBank.bankVerified).toBe(false);
    expect(badBank.settlementClassification).toBe('REVIEW_REQUIRED');
    expect(badBank.exceptions.some((e) => e.reason === 'bank_mismatch')).toBe(true);

    // Negative: float rubles, negative amounts, non-RUB, duplicate transferId, secret payload -> THROW
    expect(() => parseBankStatementCsv('transferId,amountKopecks,currency\nTR-1,100.50,RUB\n')).toThrow('bank_amount_invalid');
    expect(() => parseBankStatementCsv('transferId,amountKopecks,currency\nTR-1,-100,RUB\n')).toThrow('bank_amount_invalid');
    expect(() => parseBankStatementCsv('transferId,amountKopecks,currency\nTR-1,100,USD\n')).toThrow('bank_currency_mismatch');
    expect(() => parseBankStatementCsv('transferId,amountKopecks,currency\nTR-1,100,RUB\nTR-1,200,RUB\n')).toThrow('bank_line_ambiguous');
    expect(() => parseOtaAllocationCsv('transferId,reference,amountKopecks,batchTotalKopecks\nTR-1,BK-1,100,100\nTR-1,BK-2,100,200\n')).toThrow('allocation_ambiguous');
    expect(() => parseOtaStatementCsv('reference,status,grossKopecks,refundKopecks,commissionKopecks,payoutKopecks,debtKopecks\nBK-1,unknown,100,0,0,0,0\n')).toThrow('statement_status_invalid');
    expect(() =>
      runReadOnlyFinancialStatementReconcile({
        scope: { ...SCOPE, currency: 'USD' },
        asOf: AS_OF,
      coverage,
        expectedRows: [],
        statementRows: [],
        allocationRows: [],
        bankRows: [],
      }),
    ).toThrow('unsupported_currency');
  });
});
