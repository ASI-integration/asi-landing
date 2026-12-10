import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('sutochno contract tests must not call supabase');
    },
    rpc: () => {
      throw new Error('sutochno contract tests must not call supabase rpc');
    },
  },
}));

import provenance from '../sutochno-cm-spec/provenance.json';
import { SutochnoOfflineLiveCoreAdapter } from '../channel-manager-sutochno-adapter';
import {
  SUTOCHNO_MASS_CLOSE_UNCONFIRMED_CODE,
  SUTOCHNO_MASS_OPEN_UNCONFIRMED_CODE,
  SUTOCHNO_OCCUPANCY_OVERLAP_CODE,
  SUTOCHNO_OFFLINE_CLOCK_DATE,
} from '../channel-manager-sutochno-contract';
import {
  SUTOCHNO_CM_SPEC_PROVENANCE,
  SUTOCHNO_REJECTED_LEGACY_PAYLOADS,
  assertSutochnoOccupancyDocument,
  inventedSutochnoWriteFields,
  officialSutochnoIcalExample,
  officialSutochnoRequestExample,
  parseSutochnoIcal,
  sha256PinnedSutochnoPublicContract,
  validateSutochnoOccupancyDocument,
} from '../channel-manager-sutochno-schema-validator';
import {
  ASI_OTA_CONTRACT_VALIDATION_RULES,
  assertOtaContractValidationStandard,
} from '../channel-manager-ota-adapters';

const ACCOUNT = 'acct-sutochno-schema';
const OWNER = 'owner-sutochno-schema';
const OBJECT = 'obj-sutochno-1';
const PROPERTY = 'prop-sutochno-schema';

function specFile(): Buffer {
  const normalized = readFileSync(
    resolve(process.cwd(), 'src/lib/booking-ops/sutochno-cm-spec/official-public-contract.json'),
    'utf8',
  ).replace(/\r\n/g, '\n');
  return Buffer.from(normalized, 'utf8');
}

function adapter() {
  return new SutochnoOfflineLiveCoreAdapter({
    asiAccountId: ACCOUNT,
    sutochnoOwnerId: OWNER,
    listingMap: { [OBJECT]: PROPERTY },
    seed: {
      listings: [{
        objectId: OBJECT,
        title: 'Квартира у вокзала',
        objectKind: 'apartment',
        publishedOnSutochno: true,
      }],
    },
  });
}

describe('Sutochno independent public iCal contract', () => {
  it('pins spec version, origin, obtained date and SHA-256 of the stored contract bytes', () => {
    const sha = createHash('sha256').update(specFile()).digest('hex');
    expect(sha).toBe(provenance.sha256);
    expect(sha256PinnedSutochnoPublicContract()).toBe(provenance.sha256);
    expect(SUTOCHNO_CM_SPEC_PROVENANCE).toEqual(expect.objectContaining({
      candidateId: 'sutochno',
      specVersion: '2026-12-04.1',
      openapi: '3.0.3',
      obtainedAt: '2026-12-04',
      sha256: '1f4645edb122d0e8594bccd2166fa475cc5f5bcf5b9960641f6a9c4a8f5790eb',
      officialPrimaryAvailable: true,
    }));
    expect(SUTOCHNO_CM_SPEC_PROVENANCE.credibilityLimitation).toMatch(/not a vendor Channel Manager API spec/);
    expect(assertOtaContractValidationStandard).not.toThrow();
    expect(ASI_OTA_CONTRACT_VALIDATION_RULES.simulatorIsNotSchemaOracle).toBe(true);
  });

  it('keeps the schema validator independent from adapter and simulator', () => {
    const validator = readFileSync(
      resolve(process.cwd(), 'src/lib/booking-ops/channel-manager-sutochno-schema-validator.ts'),
      'utf8',
    );
    expect(validator).not.toMatch(/channel-manager-sutochno-adapter/);
    expect(validator).not.toMatch(/channel-manager-sutochno-simulated-transport/);
    expect(validator).toMatch(/official-public-contract\.json/);
  });

  it('accepts the official occupancy example and rejects invented price, guest and hourly payloads', () => {
    expect(validateSutochnoOccupancyDocument(officialSutochnoRequestExample('publishImportCalendar')).valid).toBe(true);
    expect(parseSutochnoIcal(officialSutochnoIcalExample()).events[0]).toEqual(expect.objectContaining({
      uid: 'busy-20261210@sutochno.example',
      dtstart: '2026-12-10',
      dtend: '2026-12-12',
    }));
    expect(inventedSutochnoWriteFields(SUTOCHNO_REJECTED_LEGACY_PAYLOADS.restPrices)).toContain('prices');
    expect(inventedSutochnoWriteFields(SUTOCHNO_REJECTED_LEGACY_PAYLOADS.guestAndPriceOnEvent)).toEqual(
      expect.arrayContaining(['events[0].night_price', 'events[0].phone']),
    );
    expect(inventedSutochnoWriteFields(SUTOCHNO_REJECTED_LEGACY_PAYLOADS.hourlyEvent)).toEqual(
      expect.arrayContaining(['events[0].dtstart', 'events[0].dtend']),
    );
    expect(() => assertSutochnoOccupancyDocument(SUTOCHNO_REJECTED_LEGACY_PAYLOADS.hourlyEvent)).toThrow();
    expect(() => assertSutochnoOccupancyDocument(SUTOCHNO_REJECTED_LEGACY_PAYLOADS.guestAndPriceOnEvent)).toThrow();
  });

  it('validates adapter-serialized iCal against the pinned schema, not against the simulator', () => {
    const sutochno = adapter();
    sutochno.simulateOccupiedNightsWrite(OBJECT, [{
      uid: 'busy-20261220@asi.example',
      dtstart: '2026-12-20',
      dtend: '2026-12-21',
    }]);
    const ics = sutochno.readOfficialIcs(OBJECT);
    const parsed = parseSutochnoIcal(ics);
    expect(validateSutochnoOccupancyDocument(parsed).valid).toBe(true);
    expect(parsed.events[0]).toEqual(expect.objectContaining({
      dtstart: '2026-12-20',
      dtend: '2026-12-21',
    }));
    expect(JSON.stringify(parsed)).not.toMatch(/night_price/);
    expect(JSON.stringify(parsed)).not.toMatch(/"prices"/);
  });

  it('treats iCal DTEND as exclusive occupancy and keeps adjacent nights', async () => {
    const sutochno = adapter();
    sutochno.simulateOccupiedNightsWrite(OBJECT, [
      { uid: 'a', dtstart: '2026-12-20', dtend: '2026-12-21' },
      { uid: 'b', dtstart: '2026-12-21', dtend: '2026-12-22' },
    ]);
    const calendar = await sutochno.readCalendar();
    expect(calendar.find((day) => day.date === '2026-12-20')?.availabilityStatus).toBe('blocked');
    expect(calendar.find((day) => day.date === '2026-12-21')?.availabilityStatus).toBe('blocked');
    expect(calendar.some((day) => day.date === '2026-12-22')).toBe(false);
  });

  it('returns 409 and does not mutate occupancy when apartment ranges overlap', () => {
    const sutochno = adapter();
    sutochno.simulateOccupiedNightsWrite(OBJECT, [{
      uid: 'keep',
      dtstart: '2026-12-10',
      dtend: '2026-12-12',
    }]);
    const before = sutochno.transport.snapshot().occupancyByObjectId[OBJECT];
    expect(() => sutochno.simulateOccupiedNightsWrite(OBJECT, [
      { uid: 'keep', dtstart: '2026-12-10', dtend: '2026-12-12' },
      { uid: 'overlap', dtstart: '2026-12-11', dtend: '2026-12-13' },
    ])).toThrowError(/409/);
    try {
      sutochno.simulateOccupiedNightsWrite(OBJECT, [
        { uid: 'keep', dtstart: '2026-12-10', dtend: '2026-12-12' },
        { uid: 'overlap', dtstart: '2026-12-11', dtend: '2026-12-13' },
      ]);
      throw new Error('expected overlap');
    } catch (error) {
      expect(error).toMatchObject({ code: SUTOCHNO_OCCUPANCY_OVERLAP_CODE, status: 409 });
    }
    expect(sutochno.transport.snapshot().occupancyByObjectId[OBJECT]).toEqual(before);
  });

  it('treats an empty iCal as a dangerous mass-open and a long close as a dangerous mass-close', () => {
    const sutochno = adapter();
    expect(() => sutochno.rejectUnconfirmedMassOpen()).toThrowError(/confirmMassOpen/);
    try {
      sutochno.rejectUnconfirmedMassOpen();
    } catch (error) {
      expect(error).toMatchObject({ code: SUTOCHNO_MASS_OPEN_UNCONFIRMED_CODE });
    }

    sutochno.simulateOccupiedNightsWrite(OBJECT, [{
      uid: 'keep',
      dtstart: '2026-12-20',
      dtend: '2026-12-21',
    }]);
    const accepted = sutochno.transport.snapshot().occupancyByObjectId[OBJECT];
    expect(() => sutochno.simulateImportFeedWrite(OBJECT, {
      prodid: '-//ASI//empty',
      events: [],
    })).toThrowError(/confirmMassOpen/);
    expect(sutochno.transport.snapshot().occupancyByObjectId[OBJECT]).toEqual(accepted);

    const longClose = {
      prodid: '-//ASI//close',
      calscale: 'GREGORIAN' as const,
      events: [{
        uid: 'year',
        dtstart: SUTOCHNO_OFFLINE_CLOCK_DATE,
        dtend: '2027-02-01',
        status: 'CONFIRMED' as const,
      }],
    };
    expect(() => sutochno.simulateImportFeedWrite(OBJECT, longClose)).toThrowError(/confirmMassClose/);
    try {
      sutochno.simulateImportFeedWrite(OBJECT, longClose);
    } catch (error) {
      expect(error).toMatchObject({ code: SUTOCHNO_MASS_CLOSE_UNCONFIRMED_CODE });
    }
    expect(sutochno.transport.snapshot().occupancyByObjectId[OBJECT]).toEqual(accepted);
    sutochno.simulateImportFeedWrite(OBJECT, longClose, { confirmMassClose: true });
    expect(sutochno.transport.snapshot().occupancyByObjectId[OBJECT]?.events[0]?.uid).toBe('year');
  });
});
