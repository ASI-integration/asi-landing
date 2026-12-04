import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('avito contract tests must not call supabase');
    },
    rpc: () => {
      throw new Error('avito contract tests must not call supabase rpc');
    },
  },
}));

import provenance from '../avito-str-spec/provenance.json';
import { AvitoOfflineLiveCoreAdapter } from '../channel-manager-avito-adapter';
import {
  AVITO_INTERVAL_OVERLAP_CODE,
  AVITO_OCCUPANCY_OVERLAP_CODE,
  AVITO_OFFLINE_CLOCK_DATE,
  AVITO_YEAR_AHEAD_CLOSE_UNCONFIRMED_CODE,
  AVITO_YEAR_AHEAD_NIGHTS,
  avitoShiftDate,
  avitoYearAheadNights,
} from '../channel-manager-avito-contract';
import {
  AVITO_REJECTED_LEGACY_PAYLOADS,
  AVITO_STR_SPEC_PROVENANCE,
  assertAvitoWritePayload,
  inventedAvitoWriteFields,
  officialAvitoRequestExample,
  sha256PinnedAvitoStrOpenApi,
  validateAvitoWritePayload,
} from '../channel-manager-avito-schema-validator';
import {
  ASI_OTA_CONTRACT_VALIDATION_RULES,
  assertOtaContractValidationStandard,
} from '../channel-manager-ota-adapters';

const ACCOUNT = 'acct-avito-schema';
const USER = 44002;
const ITEM = 88002;
const PROPERTY = 'prop-avito-schema';

function specFile(): Buffer {
  const normalized = readFileSync(resolve(process.cwd(), 'src/lib/booking-ops/avito-str-spec/avito-str-openapi.json'), 'utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalized, 'utf8');
}

function adapter() {
  return new AvitoOfflineLiveCoreAdapter({
    asiAccountId: ACCOUNT,
    avitoUserId: USER,
    listingMap: { [String(ITEM)]: PROPERTY },
    seed: {
      items: [{ id: ITEM, title: 'Студия', status: 'active' }],
      bookingsByItemId: {
        [String(ITEM)]: [{
          avito_booking_id: 50001,
          base_price: 8000,
          check_in: '2026-12-10',
          check_out: '2026-12-12',
          contact: { email: 'a@example.test', name: 'Анна' },
          guest_count: 1,
          nights: 2,
          safe_deposit: { owner_amount: 4500, tax: 500, total_amount: 5000 },
          status: 'active',
        }],
      },
    },
  });
}

describe('Avito independent OpenAPI contract', () => {
  it('pins spec version, origin, obtained date and SHA-256 of the stored OpenAPI bytes', () => {
    const sha = createHash('sha256').update(specFile()).digest('hex');
    expect(sha).toBe(provenance.sha256);
    expect(sha256PinnedAvitoStrOpenApi()).toBe(provenance.sha256);
    expect(AVITO_STR_SPEC_PROVENANCE).toEqual(expect.objectContaining({
      candidateId: 'avito',
      specTitle: 'Краткосрочная аренда',
      specVersion: '1',
      openapi: '3.0.0',
      obtainedAt: '2026-12-04',
      sha256: '7cc814fc70f513aad3ab90deb1bb6216b270c47a7914b80528a3a7cc26ae1bd6',
      officialPrimaryAvailable: false,
    }));
    expect(AVITO_STR_SPEC_PROVENANCE.credibilityLimitation).toMatch(/Official Avito OpenAPI blob was not re-fetched/);
    expect(assertOtaContractValidationStandard).not.toThrow();
    expect(ASI_OTA_CONTRACT_VALIDATION_RULES.simulatorIsNotSchemaOracle).toBe(true);
  });

  it('keeps the schema validator independent from adapter and simulator', () => {
    const validator = readFileSync(resolve(process.cwd(), 'src/lib/booking-ops/channel-manager-avito-schema-validator.ts'), 'utf8');
    expect(validator).not.toMatch(/channel-manager-avito-adapter/);
    expect(validator).not.toMatch(/channel-manager-avito-simulated-transport/);
    expect(validator).toMatch(/avito-str-openapi\.json/);
  });

  it('accepts official OpenAPI request examples and rejects the previous invented payloads', () => {
    expect(validateAvitoWritePayload('putBookingsInfo', officialAvitoRequestExample('putBookingsInfo')).valid).toBe(true);
    expect(validateAvitoWritePayload('postRealtyPrices', officialAvitoRequestExample('postRealtyPrices')).valid).toBe(true);
    expect(validateAvitoWritePayload('putIntervals', officialAvitoRequestExample('putIntervals')).valid).toBe(true);
    expect(validateAvitoWritePayload('postBaseParams', officialAvitoRequestExample('postBaseParams')).valid).toBe(true);

    expect(inventedAvitoWriteFields('putBookingsInfo', AVITO_REJECTED_LEGACY_PAYLOADS.occupancyDateOnly)).toContain('bookings[].date');
    expect(inventedAvitoWriteFields('postRealtyPrices', AVITO_REJECTED_LEGACY_PAYLOADS.pricesPeriodsPrice)).toContain('periods');
    expect(inventedAvitoWriteFields('putIntervals', AVITO_REJECTED_LEGACY_PAYLOADS.intervalsDateFromTo)).toEqual(expect.arrayContaining(['intervals[].date_from', 'intervals[].date_to']));
    expect(inventedAvitoWriteFields('postBaseParams', AVITO_REJECTED_LEGACY_PAYLOADS.baseMinStayDays)).toContain('min_stay_days');
    expect(() => assertAvitoWritePayload('putBookingsInfo', AVITO_REJECTED_LEGACY_PAYLOADS.occupancyDateOnly)).toThrow(/bookings\[\]\.date/);
    expect(() => assertAvitoWritePayload('postRealtyPrices', AVITO_REJECTED_LEGACY_PAYLOADS.pricesPeriodsPrice)).toThrow(/periods/);
    expect(() => assertAvitoWritePayload('putIntervals', AVITO_REJECTED_LEGACY_PAYLOADS.intervalsDateFromTo)).toThrow(/date_from/);
    expect(() => assertAvitoWritePayload('postBaseParams', AVITO_REJECTED_LEGACY_PAYLOADS.baseMinStayDays)).toThrow(/min_stay_days/);
  });

  it('validates adapter-serialized writes against the pinned schema, not against the simulator', () => {
    const avito = adapter();
    avito.simulateOccupiedNightsWrite(ITEM, ['2026-12-20']);
    avito.simulatePriceWrite(ITEM, {
      prices: [{
        date_from: '2026-12-20',
        date_to: '2026-12-21',
        night_price: 1500,
        extra_guest_fee: 500,
        minimal_duration: 1,
      }],
    });
    avito.simulateIntervalWrite(ITEM, {
      intervals: [{ date_start: '2026-12-22', date_end: '2026-12-23', open: 2 }],
    }, { confirmYearAheadClose: true });
    avito.simulateBaseParamsWrite(ITEM, {
      minimal_duration: 1,
      night_price: 3000,
      extra_guest_fee: 500,
      instant: { active: true, max_days: 30, min_days: 3 },
      refund: { days: 7 },
      discount: [{ percent: 10, threshold: 3 }],
    });
    const journal = avito.transport.getRequestJournal();
    const occupancy = journal.find((row) => row.method === 'POST' && row.path.includes('/bookings'))?.body;
    const prices = journal.find((row) => row.path.includes('/prices'))?.body;
    const intervals = journal.find((row) => row.path === '/realty/v1/items/intervals')?.body;
    const base = journal.find((row) => row.path.endsWith('/base'))?.body;
    expect(validateAvitoWritePayload('putBookingsInfo', occupancy).valid).toBe(true);
    expect(validateAvitoWritePayload('postRealtyPrices', prices).valid).toBe(true);
    expect(validateAvitoWritePayload('putIntervals', intervals).valid).toBe(true);
    expect(validateAvitoWritePayload('postBaseParams', base).valid).toBe(true);
    expect(occupancy).toEqual(expect.objectContaining({
      bookings: [expect.objectContaining({ date_start: '2026-12-20', date_end: '2026-12-21', type: 'manual' })],
    }));
    expect(prices).toEqual(expect.objectContaining({
      prices: [expect.objectContaining({ night_price: 1500 })],
    }));
    expect(JSON.stringify(prices)).not.toMatch(/"periods"/);
    expect(JSON.stringify(occupancy)).not.toMatch(/"date":/);
  });

  it('treats occupancy date_end as exclusive and prices date_to as inclusive', async () => {
    const avito = adapter();
    avito.simulateOccupiedNightsWrite(ITEM, ['2026-12-20']);
    avito.simulatePriceWrite(ITEM, {
      prices: [{ date_from: '2026-12-20', date_to: '2026-12-21', night_price: 1990, extra_guest_fee: 0, minimal_duration: 1 }],
    });
    const calendar = await avito.readCalendar();
    expect(calendar.some((day) => day.date === '2026-12-20' && day.availabilityStatus === 'blocked')).toBe(true);
    expect(calendar.some((day) => day.date === '2026-12-21' && day.availabilityStatus === 'blocked')).toBe(false);
    const rates = await avito.readRates();
    expect(rates.some((day) => day.date === '2026-12-20' && day.priceAmount === 1990)).toBe(true);
    expect(rates.some((day) => day.date === '2026-12-21' && day.priceAmount === 1990)).toBe(true);
  });

  it('returns 409 and does not close occupancy when the span overlaps a paid Avito booking', () => {
    const avito = adapter();
    expect(() => avito.simulateAvailabilityWrite(ITEM, {
      bookings: [{ date_start: '2026-12-11', date_end: '2026-12-13', type: 'manual' }],
      source: 'asi',
    })).toThrowError(/409/);
    try {
      avito.simulateAvailabilityWrite(ITEM, {
        bookings: [{ date_start: '2026-12-11', date_end: '2026-12-13', type: 'booking' }],
        source: 'asi',
      });
      throw new Error('expected 409');
    } catch (error) {
      expect(error).toMatchObject({ code: AVITO_OCCUPANCY_OVERLAP_CODE, status: 409 });
    }
    expect(avito.transport.snapshot().occupancyByItemId[String(ITEM)]).toBeUndefined();
  });

  it('moves unconfirmed bookings to overbook when prices cover their nights', () => {
    const avito = adapter();
    avito.transport.seedBooking(ITEM, {
      avito_booking_id: 50002,
      check_in: '2026-12-20',
      check_out: '2026-12-22',
      status: 'pending',
      contact: { email: 'b@example.test', name: 'Борис' },
    });
    avito.simulatePriceWrite(ITEM, {
      prices: [{ date_from: '2026-12-20', date_to: '2026-12-20', night_price: 1500, extra_guest_fee: 0, minimal_duration: 1 }],
    });
    const pendingGone = avito.readOfficialBookings(ITEM, true);
    expect(pendingGone.find((row) => row.avito_booking_id === 50002)?.status).toBe('overbook');
    expect(avito.normalizeBookingStatus('overbook')).toBe('unknown');
    expect(pendingGone.find((row) => row.avito_booking_id === 50001)?.status).toBe('active');
  });

  it('treats empty intervals as a dangerous year-ahead close and requires an explicit ASI confirmation', async () => {
    const avito = adapter();
    expect(() => avito.rejectUnconfirmedYearAheadClose()).toThrowError(/confirmYearAheadClose/);
    try {
      avito.rejectUnconfirmedYearAheadClose();
    } catch (error) {
      expect(error).toMatchObject({ code: AVITO_YEAR_AHEAD_CLOSE_UNCONFIRMED_CODE });
    }
    const empty = officialAvitoRequestExample('putIntervals') as { intervals: unknown[]; item_id: number };
    const closed = { ...empty, intervals: [], item_id: ITEM, source: 'asi' };
    expect(validateAvitoWritePayload('putIntervals', closed).valid).toBe(true);
    avito.simulateIntervalWrite(ITEM, { intervals: [], source: 'asi' }, { confirmYearAheadClose: true });
    const calendar = await avito.readCalendar();
    expect(avito.transport.snapshot().intervalsByItemId[String(ITEM)]?.yearAheadClose).toBe(true);
    expect(calendar.some((day) => day.date === '2026-12-20' && day.availabilityStatus === 'blocked')).toBe(true);
    expect(calendar.every((day) => day.availabilityStatus === 'blocked')).toBe(true);
  });

  it('rejects overlapping intervals, keeps adjacent intervals, and does not mutate state on overlap', async () => {
    const avito = adapter();
    const before = avito.transport.snapshot().intervalsByItemId[String(ITEM)];
    expect(() => avito.simulateIntervalWrite(ITEM, {
      intervals: [
        { date_start: '2026-12-20', date_end: '2026-12-23', open: 1 },
        { date_start: '2026-12-22', date_end: '2026-12-24', open: 1 },
      ],
      source: 'asi',
    }, { confirmYearAheadClose: true })).toThrowError(/400/);
    try {
      avito.simulateIntervalWrite(ITEM, {
        intervals: [
          { date_start: '2026-12-20', date_end: '2026-12-23', open: 1 },
          { date_start: '2026-12-22', date_end: '2026-12-24', open: 1 },
        ],
        source: 'asi',
      }, { confirmYearAheadClose: true });
      throw new Error('expected interval overlap');
    } catch (error) {
      expect(error).toMatchObject({ code: AVITO_INTERVAL_OVERLAP_CODE, status: 400 });
    }
    expect(avito.transport.snapshot().intervalsByItemId[String(ITEM)]).toEqual(before);

    avito.simulateIntervalWrite(ITEM, {
      intervals: [
        { date_start: '2026-12-20', date_end: '2026-12-21', open: 1 },
        { date_start: '2026-12-21', date_end: '2026-12-22', open: 2 },
      ],
      source: 'asi',
    }, { confirmYearAheadClose: true });
    const calendar = await avito.readCalendar();
    expect(calendar.find((day) => day.date === '2026-12-20')?.availabilityStatus).toBe('open');
    expect(calendar.find((day) => day.date === '2026-12-21')?.availabilityStatus).toBe('open');
    expect(calendar.find((day) => day.date === '2026-12-22')?.availabilityStatus).toBe('blocked');
  });

  it('enforces confirmYearAheadClose at runtime and leaves interval state unchanged on refusal', () => {
    const avito = adapter();
    avito.simulateIntervalWrite(ITEM, {
      intervals: [{ date_start: '2026-12-22', date_end: '2026-12-23', open: 1 }],
      source: 'asi',
    }, { confirmYearAheadClose: true });
    const accepted = avito.transport.snapshot().intervalsByItemId[String(ITEM)];
    expect(accepted?.intervals).toEqual([{ date_start: '2026-12-22', date_end: '2026-12-23', open: 1 }]);

    const refusals: Array<undefined | null | { confirmYearAheadClose?: boolean }> = [
      undefined,
      null,
      {},
      { confirmYearAheadClose: false },
    ];
    for (const safety of refusals) {
      expect(() => avito.simulateIntervalWrite(ITEM, { intervals: [], source: 'asi' }, safety))
        .toThrowError(/confirmYearAheadClose/);
      try {
        avito.simulateIntervalWrite(ITEM, { intervals: [], source: 'asi' }, safety);
        throw new Error('expected unconfirmed year-ahead close');
      } catch (error) {
        expect(error).toMatchObject({ code: AVITO_YEAR_AHEAD_CLOSE_UNCONFIRMED_CODE });
      }
      expect(avito.transport.snapshot().intervalsByItemId[String(ITEM)]).toEqual(accepted);
    }
    expect(JSON.stringify(avito.transport.getRequestJournal().map((row) => row.body))).not.toMatch(/confirmYearAheadClose/);
  });

  it('closes the full 365-night year-ahead horizon except confirmed open nights', async () => {
    const avito = adapter();
    avito.simulateIntervalWrite(ITEM, {
      intervals: [{ date_start: '2026-12-22', date_end: '2026-12-23', open: 1 }],
      source: 'asi',
    }, { confirmYearAheadClose: true });
    const state = avito.transport.snapshot().intervalsByItemId[String(ITEM)];
    const nights = avitoYearAheadNights(AVITO_OFFLINE_CLOCK_DATE);
    expect(nights).toHaveLength(AVITO_YEAR_AHEAD_NIGHTS);
    expect(state?.yearAheadFrom).toBe(AVITO_OFFLINE_CLOCK_DATE);
    expect(state?.yearAheadUntil).toBe(avitoShiftDate(AVITO_OFFLINE_CLOCK_DATE, AVITO_YEAR_AHEAD_NIGHTS));

    const calendar = await avito.readCalendar();
    const byDate = new Map(calendar.map((day) => [day.date, day.availabilityStatus]));
    expect(nights.every((date) => byDate.has(date))).toBe(true);
    expect(byDate.get(nights[0])).toBe('blocked');
    expect(byDate.get(nights[nights.length - 1])).toBe('blocked');
    expect(byDate.get('2026-12-22')).toBe('open');
    expect(byDate.get(avitoShiftDate(nights[nights.length - 1], 1))).toBeUndefined();
  });
});
