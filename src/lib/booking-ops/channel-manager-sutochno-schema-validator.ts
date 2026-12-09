/**
 * Independent Sutochno occupancy validator.
 *
 * Reads the pinned public contract and compiles JSON Schema with AJV.
 * Must not import the adapter or the simulator — those are the units under test.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import {
  assertOtaAdapterContractEvidence,
  type OtaAdapterSpecProvenance,
} from './channel-manager-ota-contract';
import provenanceJson from './sutochno-cm-spec/provenance.json';
import specJson from './sutochno-cm-spec/official-public-contract.json';
import {
  SUTOCHNO_HOURLY_DISABLED_CODE,
  SUTOCHNO_SCHEMA_INVALID_CODE,
  assertValidIsoDate,
  type SutochnoIcalOccupancyDocument,
  type SutochnoIcalVEvent,
} from './channel-manager-sutochno-contract';

export type SutochnoWriteOperationId = 'publishImportCalendar';

export type SutochnoSchemaValidationResult = {
  valid: boolean;
  operationId: SutochnoWriteOperationId | 'getExportCalendar';
  errors: string[];
};

type OpenApiSpec = {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> };
};

type OpenApiOperation = {
  operationId?: string;
  requestBody?: {
    required?: boolean;
    content?: {
      'application/json'?: {
        schema?: unknown;
        example?: unknown;
      };
      'text/calendar'?: {
        schema?: unknown;
        example?: unknown;
      };
    };
  };
  responses?: Record<string, {
    content?: {
      'text/calendar'?: { example?: unknown };
    };
  }>;
};

const SPEC_PATH = join(process.cwd(), 'src/lib/booking-ops/sutochno-cm-spec/official-public-contract.json');

let cachedSpec: OpenApiSpec | null = null;
let cachedValidator: ValidateFunction | null = null;

function loadSpecBytes(): Buffer {
  const normalized = readFileSync(SPEC_PATH).toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalized, 'utf8');
}

export function loadPinnedSutochnoPublicContract(): OpenApiSpec {
  if (cachedSpec) return cachedSpec;
  cachedSpec = specJson as OpenApiSpec;
  return cachedSpec;
}

export function sha256PinnedSutochnoPublicContract(): string {
  return createHash('sha256').update(loadSpecBytes()).digest('hex');
}

export const SUTOCHNO_CM_SPEC_PROVENANCE: OtaAdapterSpecProvenance = {
  candidateId: 'sutochno',
  specTitle: provenanceJson.title,
  specVersion: provenanceJson.specVersion,
  openapi: provenanceJson.openapi,
  origin: provenanceJson.mirrorOrigin,
  obtainedAt: provenanceJson.obtainedAt,
  sha256: provenanceJson.sha256,
  officialPrimaryAvailable: provenanceJson.officialPrimaryAvailable,
  credibilityLimitation: provenanceJson.credibilityLimitation,
  schemaValidatorIndependentFromAdapter: true,
  fixturesIndependentFromAdapter: true,
};

assertOtaAdapterContractEvidence(SUTOCHNO_CM_SPEC_PROVENANCE);

function rewriteOpenApiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map((item) => rewriteOpenApiSchema(item));
  if (!schema || typeof schema !== 'object') return schema;
  const rec = schema as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (key === 'nullable' || key === 'example' || key === 'examples') continue;
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      next.properties = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, child]) => [name, rewriteOpenApiSchema(child)]),
      );
      continue;
    }
    next[key] = rewriteOpenApiSchema(value);
  }
  if (rec.nullable === true) {
    if (typeof next.type === 'string') next.type = [next.type, 'null'];
    else if (Array.isArray(next.type) && !next.type.includes('null')) next.type = [...next.type, 'null'];
  }
  return next;
}

function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`.trim());
}

function occupancyValidator(): ValidateFunction {
  if (cachedValidator) return cachedValidator;
  const spec = loadPinnedSutochnoPublicContract();
  const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  ajv.addSchema({
    $id: 'https://asi.local/sutochno-public-contract.json',
    components: {
      schemas: Object.fromEntries(
        Object.entries(spec.components.schemas).map(([name, schema]) => [name, rewriteOpenApiSchema(schema)]),
      ),
    },
  });
  cachedValidator = ajv.compile({
    $ref: 'https://asi.local/sutochno-public-contract.json#/components/schemas/IcalOccupancyDocument',
  });
  return cachedValidator;
}

export function validateSutochnoOccupancyDocument(
  body: unknown,
): SutochnoSchemaValidationResult {
  const validate = occupancyValidator();
  const valid = validate(body) === true;
  const errors = valid ? [] : formatErrors(validate.errors);
  if (valid && body && typeof body === 'object') {
    const document = body as SutochnoIcalOccupancyDocument;
    if(/[\r\n]/.test(document.prodid))errors.push('prodid must be a single line');
    for (const event of document.events) {
      if(/[\r\n]/.test(event.uid)||/[\r\n]/.test(event.summary??''))errors.push('VEVENT text must be a single line');
      try {
        assertValidIsoDate(event.dtstart);
        assertValidIsoDate(event.dtend);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'invalid date');
      }
      if (event.dtend <= event.dtstart) errors.push('events[].dtend must be exclusive and after dtstart');
    }
  }
  return {
    valid: errors.length === 0,
    operationId: 'publishImportCalendar',
    errors,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asItems(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

export function inventedSutochnoWriteFields(body: unknown): string[] {
  const rec = asRecord(body);
  const hits: string[] = [];
  for (const key of ['prices', 'night_price', 'min_stay', 'rooms', 'phone', 'email', 'payout', 'commission']) {
    if (key in rec) hits.push(key);
  }
  for (const [index, item] of asItems(rec.events).entries()) {
    for (const key of ['night_price', 'price', 'min_stay', 'phone', 'email', 'guest', 'dtstart_time', 'check_in_time']) {
      if (key in item) hits.push(`events[${index}].${key}`);
    }
    if (typeof item.dtstart === 'string' && item.dtstart.includes('T')) hits.push(`events[${index}].dtstart`);
    if (typeof item.dtend === 'string' && item.dtend.includes('T')) hits.push(`events[${index}].dtend`);
  }
  return hits;
}

export function assertSutochnoOccupancyDocument(body: unknown): SutochnoIcalOccupancyDocument {
  const result = validateSutochnoOccupancyDocument(body);
  const invented = inventedSutochnoWriteFields(body);
  if (!result.valid || invented.length > 0) {
    throw Object.assign(
      new Error(`Sutochno occupancy payload rejected by pinned public contract: ${[...result.errors, ...invented].join('; ')}`),
      { code: SUTOCHNO_SCHEMA_INVALID_CODE, errors: [...result.errors, ...invented] },
    );
  }
  return body as SutochnoIcalOccupancyDocument;
}

function findOperation(operationId: string): OpenApiOperation {
  const spec = loadPinnedSutochnoPublicContract();
  for (const pathItem of Object.values(spec.paths)) {
    for (const operation of Object.values(pathItem)) {
      if (!operation || typeof operation !== 'object') continue;
      const rec = operation as OpenApiOperation;
      if (rec.operationId === operationId) return rec;
    }
  }
  throw new Error(`Pinned Sutochno public contract is missing operation ${operationId}.`);
}

export function officialSutochnoRequestExample(operationId: SutochnoWriteOperationId): unknown {
  const example = findOperation(operationId).requestBody?.content?.['application/json']?.example;
  if (example === undefined) {
    throw new Error(`Pinned Sutochno public contract has no request example for ${operationId}.`);
  }
  return structuredClone(example);
}

export function officialSutochnoIcalExample(): string {
  const example = findOperation('getExportCalendar').responses?.['200']?.content?.['text/calendar']?.example;
  if (typeof example !== 'string') {
    throw new Error('Pinned Sutochno public contract has no iCal example.');
  }
  return example;
}

function icalDateToIso(value: string): string {
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (!compact) {
    throw Object.assign(new Error(`Sutochno iCal DATE must be YYYYMMDD, got ${value}`), {
      code: SUTOCHNO_SCHEMA_INVALID_CODE,
    });
  }
  return `${compact[1]}-${compact[2]}-${compact[3]}`;
}

function isoToIcalDate(value: string): string {
  assertValidIsoDate(value);
  return value.replaceAll('-', '');
}

export function parseSutochnoIcal(calendar: string): SutochnoIcalOccupancyDocument {
  if (Buffer.byteLength(calendar, 'utf8') > 512_000) {
    throw Object.assign(new Error('iCal exceeds size limit'), { code: SUTOCHNO_SCHEMA_INVALID_CODE });
  }
  const unfolded = calendar.replace(/\r?\n[ \t]/g, '').replace(/\r\n/g, '\n').split('\n');
  const nonempty=unfolded.map(line=>line.trim()).filter(Boolean);
  if (nonempty[0] !== 'BEGIN:VCALENDAR' || nonempty[nonempty.length-1] !== 'END:VCALENDAR' ||
      nonempty.filter(line=>line==='BEGIN:VCALENDAR').length!==1 || nonempty.filter(line=>line==='END:VCALENDAR').length!==1) {
    throw Object.assign(new Error('iCal calendar required'), { code: SUTOCHNO_SCHEMA_INVALID_CODE });
  }
  let prodid = '';
  let calscale: 'GREGORIAN' | undefined;
  const events: SutochnoIcalVEvent[] = [];
  let current: Record<string, string> | null = null;
  for (const raw of unfolded) {
    const line = raw.trim();
    if (!line) continue;
    if (line === 'BEGIN:VEVENT') {
      if (current) throw Object.assign(new Error('nested VEVENT'), { code: SUTOCHNO_SCHEMA_INVALID_CODE });
      current = {};
      continue;
    }
    if (line === 'END:VEVENT') {
      if (!current) throw Object.assign(new Error('unmatched VEVENT'), { code: SUTOCHNO_SCHEMA_INVALID_CODE });
      const uid = current.UID?.trim();
      const dtstartRaw = current.DTSTART;
      const dtendRaw = current.DTEND;
      if (!uid || !dtstartRaw || !dtendRaw) {
        throw Object.assign(new Error('VEVENT needs UID, DTSTART and DTEND'), { code: SUTOCHNO_SCHEMA_INVALID_CODE });
      }
      if (dtstartRaw.includes('T') || dtendRaw.includes('T')) {
        throw Object.assign(new Error('Почасовая аренда в этом пакете Суточно.ру отключена.'), {
          code: SUTOCHNO_HOURLY_DISABLED_CODE,
        });
      }
      events.push({
        uid,
        dtstart: icalDateToIso(dtstartRaw.replace(/^.*:/, '')),
        dtend: icalDateToIso(dtendRaw.replace(/^.*:/, '')),
        ...(current.STATUS ? { status: current.STATUS as SutochnoIcalVEvent['status'] } : {}),
        ...(current.SUMMARY ? { summary: current.SUMMARY } : {}),
      });
      current = null;
      continue;
    }
    if (line.startsWith('PRODID:')) prodid = line.slice('PRODID:'.length);
    if (line.startsWith('CALSCALE:')) calscale = line.slice('CALSCALE:'.length) as 'GREGORIAN';
    if (current && !line.startsWith('BEGIN:') && !line.startsWith('END:')) {
      const split = line.indexOf(':');
      if (split < 0) continue;
      const name = line.slice(0, split).split(';')[0]?.toUpperCase();
      const value = line.slice(split + 1);
      if (name && ['UID', 'DTSTART', 'DTEND', 'STATUS', 'SUMMARY'].includes(name)) current[name] = value;
      if (name && ['RRULE', 'RDATE', 'EXDATE'].includes(name)) {
        throw Object.assign(new Error('iCal recurrence is not in the public Sutochno occupancy contract'), {
          code: SUTOCHNO_SCHEMA_INVALID_CODE,
        });
      }
    }
  }
  if (current) throw Object.assign(new Error('unclosed VEVENT'), { code: SUTOCHNO_SCHEMA_INVALID_CODE });
  return assertSutochnoOccupancyDocument({
    prodid: prodid || '-//Sutochno//Occupancy//RU',
    ...(calscale ? { calscale } : {}),
    events,
  });
}

export function serializeSutochnoIcal(document: SutochnoIcalOccupancyDocument): string {
  const safe = assertSutochnoOccupancyDocument(document);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${safe.prodid}`,
    `CALSCALE:${safe.calscale ?? 'GREGORIAN'}`,
  ];
  for (const event of safe.events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${event.uid}`,
      `DTSTART;VALUE=DATE:${isoToIcalDate(event.dtstart)}`,
      `DTEND;VALUE=DATE:${isoToIcalDate(event.dtend)}`,
    );
    if (event.status) lines.push(`STATUS:${event.status}`);
    if (event.summary) lines.push(`SUMMARY:${event.summary}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR', '');
  return `${lines.join('\r\n')}`;
}

export const SUTOCHNO_REJECTED_LEGACY_PAYLOADS = {
  restPrices: { prices: [{ date_from: '2026-12-20', night_price: 5200 }] },
  hourlyEvent: {
    prodid: '-//invented//hourly',
    events: [{
      uid: 'hourly-1',
      dtstart: '2026-12-10T14:00:00',
      dtend: '2026-12-10T17:00:00',
      status: 'CONFIRMED',
    }],
  },
  guestAndPriceOnEvent: {
    prodid: '-//invented//guest',
    events: [{
      uid: 'guest-1',
      dtstart: '2026-12-10',
      dtend: '2026-12-12',
      night_price: 5000,
      phone: '+79990000000',
    }],
  },
} as const;
