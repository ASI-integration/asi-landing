/**
 * Independent Avito STR request validator.
 *
 * Reads the pinned OpenAPI document and compiles JSON Schema with AJV.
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
import provenanceJson from './avito-str-spec/provenance.json';
import specJson from './avito-str-spec/avito-str-openapi.json';

export type AvitoWriteOperationId =
  | 'putBookingsInfo'
  | 'postRealtyPrices'
  | 'putIntervals'
  | 'postBaseParams';

export type AvitoSchemaValidationResult = {
  valid: boolean;
  operationId: AvitoWriteOperationId;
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
    };
  };
};

const SPEC_PATH = join(process.cwd(), 'src/lib/booking-ops/avito-str-spec/avito-str-openapi.json');

const WRITE_OPERATION_SCHEMA: Record<AvitoWriteOperationId, string> = {
  putBookingsInfo: 'PostCalendarData',
  postRealtyPrices: 'ParamPricesRealty',
  putIntervals: 'PostCalendarDataV2',
  postBaseParams: 'BaseParams',
};

let cachedSpec: OpenApiSpec | null = null;
let cachedValidators: Record<AvitoWriteOperationId, ValidateFunction> | null = null;

function loadSpecBytes(): Buffer {
  const normalized = readFileSync(SPEC_PATH).toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(normalized, 'utf8');
}

export function loadPinnedAvitoStrOpenApi(): OpenApiSpec {
  if (cachedSpec) return cachedSpec;
  cachedSpec = specJson as OpenApiSpec;
  return cachedSpec;
}

export function sha256PinnedAvitoStrOpenApi(): string {
  return createHash('sha256').update(loadSpecBytes()).digest('hex');
}

export const AVITO_STR_SPEC_PROVENANCE: OtaAdapterSpecProvenance = {
  candidateId: 'avito',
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

assertOtaAdapterContractEvidence(AVITO_STR_SPEC_PROVENANCE);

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

function compileValidators(): Record<AvitoWriteOperationId, ValidateFunction> {
  if (cachedValidators) return cachedValidators;
  const spec = loadPinnedAvitoStrOpenApi();
  const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  ajv.addSchema({
    $id: 'https://asi.local/avito-str-openapi.json',
    components: {
      schemas: Object.fromEntries(
        Object.entries(spec.components.schemas).map(([name, schema]) => [name, rewriteOpenApiSchema(schema)]),
      ),
    },
  });
  cachedValidators = {
    putBookingsInfo: ajv.compile({ $ref: `https://asi.local/avito-str-openapi.json#/components/schemas/${WRITE_OPERATION_SCHEMA.putBookingsInfo}` }),
    postRealtyPrices: ajv.compile({ $ref: `https://asi.local/avito-str-openapi.json#/components/schemas/${WRITE_OPERATION_SCHEMA.postRealtyPrices}` }),
    putIntervals: ajv.compile({ $ref: `https://asi.local/avito-str-openapi.json#/components/schemas/${WRITE_OPERATION_SCHEMA.putIntervals}` }),
    postBaseParams: ajv.compile({ $ref: `https://asi.local/avito-str-openapi.json#/components/schemas/${WRITE_OPERATION_SCHEMA.postBaseParams}` }),
  };
  return cachedValidators;
}

export function validateAvitoWritePayload(
  operationId: AvitoWriteOperationId,
  body: unknown,
): AvitoSchemaValidationResult {
  const validate = compileValidators()[operationId];
  const valid = validate(body) === true;
  return {
    valid,
    operationId,
    errors: valid ? [] : formatErrors(validate.errors),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asItems(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

/**
 * OpenAPI 3 allows unspecified properties. These keys were invented by the
 * previous adapter/simulator pair and must be rejected even if AJV accepts them.
 */
export function inventedAvitoWriteFields(operationId: AvitoWriteOperationId, body: unknown): string[] {
  const rec = asRecord(body);
  if (operationId === 'putBookingsInfo') {
    return asItems(rec.bookings).flatMap((item) => ('date' in item ? ['bookings[].date'] : []));
  }
  if (operationId === 'postRealtyPrices') {
    const root = 'periods' in rec ? ['periods'] : [];
    const prices = asItems(rec.prices).flatMap((item) => ('price' in item ? ['prices[].price'] : []));
    return [...root, ...prices];
  }
  if (operationId === 'putIntervals') {
    return asItems(rec.intervals).flatMap((item) => {
      const hits: string[] = [];
      if ('date_from' in item) hits.push('intervals[].date_from');
      if ('date_to' in item) hits.push('intervals[].date_to');
      return hits;
    });
  }
  return 'min_stay_days' in rec ? ['min_stay_days'] : [];
}

export function assertAvitoWritePayload(operationId: AvitoWriteOperationId, body: unknown): void {
  const result = validateAvitoWritePayload(operationId, body);
  const invented = inventedAvitoWriteFields(operationId, body);
  if (!result.valid || invented.length > 0) {
    throw Object.assign(
      new Error(`Avito ${operationId} payload rejected by pinned OpenAPI schema: ${[...result.errors, ...invented].join('; ')}`),
      { code: 'avito_schema_invalid', operationId, errors: [...result.errors, ...invented] },
    );
  }
}

function findOperation(operationId: AvitoWriteOperationId): OpenApiOperation {
  const spec = loadPinnedAvitoStrOpenApi();
  for (const pathItem of Object.values(spec.paths)) {
    for (const operation of Object.values(pathItem)) {
      if (!operation || typeof operation !== 'object') continue;
      const rec = operation as OpenApiOperation;
      if (rec.operationId === operationId) return rec;
    }
  }
  throw new Error(`Pinned Avito OpenAPI is missing operation ${operationId}.`);
}

export function officialAvitoRequestExample(operationId: AvitoWriteOperationId): unknown {
  const example = findOperation(operationId).requestBody?.content?.['application/json']?.example;
  if (example === undefined) {
    throw new Error(`Pinned Avito OpenAPI has no request example for ${operationId}.`);
  }
  return structuredClone(example);
}

export const AVITO_REJECTED_LEGACY_PAYLOADS = {
  occupancyDateOnly: { bookings: [{ date: '2026-12-20' }] },
  pricesPeriodsPrice: {
    periods: [{
      date_from: '2026-12-20',
      date_to: '2026-12-21',
      price: 5200,
      extra_guest_fee: 400,
      minimal_duration: 2,
    }],
  },
  intervalsDateFromTo: {
    item_id: 88001,
    intervals: [{ date_from: '2026-12-22', date_to: '2026-12-23' }],
  },
  baseMinStayDays: { min_stay_days: 2 },
} as const;
