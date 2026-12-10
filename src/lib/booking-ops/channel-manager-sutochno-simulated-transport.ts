/**
 * In-memory Sutochno transport. Speaks only public iCal occupancy and owner
 * sync-key binding. Never opens a socket. Payloads are checked by the pinned
 * public-contract validator, not by adapter types.
 */
import {
  SUTOCHNO_ACCOUNT_SCOPE_MISMATCH_CODE,
  SUTOCHNO_DISCONNECTED_CODE,
  SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE,
  SUTOCHNO_OCCUPANCY_OVERLAP_CODE,
  SUTOCHNO_OFFICIAL_METHODS,
  SUTOCHNO_ONE_CM_CODE,
  SUTOCHNO_ONE_TARIFF_CODE,
  SUTOCHNO_RATE_LIMIT_CODE,
  SUTOCHNO_RETRYABLE_UPSTREAM_CODE,
  SUTOCHNO_UNPUBLISHED_OBJECT_CODE,
  assertMassAvailabilityConfirmed,
  rejectUnofficialSutochnoMethod,
  sutochnoHalfOpenRangesOverlap,
  type SutochnoIcalOccupancyDocument,
  type SutochnoListing,
  type SutochnoMassAvailabilitySafety,
  type SutochnoOfficialMethodId,
  type SutochnoSyncKeyBinding,
} from './channel-manager-sutochno-contract';
import {
  assertSutochnoOccupancyDocument,
  inventedSutochnoWriteFields,
  parseSutochnoIcal,
  serializeSutochnoIcal,
  validateSutochnoOccupancyDocument,
} from './channel-manager-sutochno-schema-validator';

export type SimulatedSutochnoAccountState = {
  asiAccountId: string;
  sutochnoOwnerId: string;
  listings: SutochnoListing[];
  bindingsByObjectId: Record<string, SutochnoSyncKeyBinding>;
  occupancyByObjectId: Record<string, SutochnoIcalOccupancyDocument>;
};

export type SimulatedSutochnoRequest = {
  method: 'GET' | 'PUT' | 'POST' | 'OWNER_BINDING';
  path: string;
  asiAccountId: string;
  sutochnoOwnerId: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  safety?: SutochnoMassAvailabilitySafety | null;
};

export type SimulatedSutochnoResponse = {
  status: number;
  body: unknown;
  retryable: boolean;
  retryAfterMs?: number;
  officialMethod: SutochnoOfficialMethodId | 'rejected_not_in_contract';
  code?: string;
};

export type SimulatedSutochnoTransportOptions = {
  asiAccountId: string;
  sutochnoOwnerId: string;
  seed?: Partial<Omit<SimulatedSutochnoAccountState, 'asiAccountId' | 'sutochnoOwnerId'>>;
  maxCallsPerWindow?: number;
};

const OFFICIAL_PATHS = new Map(SUTOCHNO_OFFICIAL_METHODS.map((item) => [item.path, item]));

export class SimulatedSutochnoTransport {
  readonly asiAccountId: string;
  readonly sutochnoOwnerId: string;
  simulatedCallCount = 0;
  private disconnected = false;
  private forcedStatus: number | null = null;
  private readonly maxCallsPerWindow: number;
  private readonly state: SimulatedSutochnoAccountState;
  private readonly journal: SimulatedSutochnoRequest[] = [];

  constructor(options: SimulatedSutochnoTransportOptions) {
    this.asiAccountId = options.asiAccountId;
    this.sutochnoOwnerId = options.sutochnoOwnerId;
    this.maxCallsPerWindow = options.maxCallsPerWindow ?? Number.POSITIVE_INFINITY;
    this.state = {
      asiAccountId: options.asiAccountId,
      sutochnoOwnerId: options.sutochnoOwnerId,
      listings: structuredClone(options.seed?.listings ?? []),
      bindingsByObjectId: structuredClone(options.seed?.bindingsByObjectId ?? {}),
      occupancyByObjectId: structuredClone(options.seed?.occupancyByObjectId ?? {}),
    };
  }

  snapshot(): SimulatedSutochnoAccountState {
    return structuredClone(this.state);
  }

  getRequestJournal(): SimulatedSutochnoRequest[] {
    return this.journal.map((row) => structuredClone(row));
  }

  disconnect(): void {
    this.disconnected = true;
  }

  reconnect(): void {
    this.disconnected = false;
  }

  forceUpstreamStatus(status: number | null): void {
    this.forcedStatus = status;
  }

  seedOccupancy(objectId: string, document: SutochnoIcalOccupancyDocument): void {
    this.state.occupancyByObjectId[objectId] = structuredClone(assertSutochnoOccupancyDocument(document));
  }

  request(input: SimulatedSutochnoRequest): SimulatedSutochnoResponse {
    this.simulatedCallCount += 1;
    this.journal.push(structuredClone(input));
    if (input.asiAccountId !== this.asiAccountId || input.sutochnoOwnerId !== this.sutochnoOwnerId) {
      return {
        status: 403,
        body: { error: 'account_scope_mismatch' },
        retryable: false,
        officialMethod: 'rejected_not_in_contract',
        code: SUTOCHNO_ACCOUNT_SCOPE_MISMATCH_CODE,
      };
    }
    if (this.disconnected) {
      return {
        status: 503,
        body: { error: 'disconnected' },
        retryable: true,
        officialMethod: 'get_ical_export',
        code: SUTOCHNO_DISCONNECTED_CODE,
      };
    }
    if (this.simulatedCallCount > this.maxCallsPerWindow) {
      return {
        status: 429,
        body: { error: 'rate_limited' },
        retryable: true,
        retryAfterMs: 1_000,
        officialMethod: 'get_ical_export',
        code: SUTOCHNO_RATE_LIMIT_CODE,
      };
    }
    if (this.forcedStatus === 500) {
      return {
        status: 500,
        body: { error: 'upstream' },
        retryable: true,
        officialMethod: 'get_ical_export',
        code: SUTOCHNO_RETRYABLE_UPSTREAM_CODE,
      };
    }

    const official = OFFICIAL_PATHS.get(input.path);
    if (!official || official.http !== input.method) {
      return {
        status: 404,
        body: { error: 'method_not_in_official_contract', path: input.path },
        retryable: false,
        officialMethod: 'rejected_not_in_contract',
        code: SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE,
      };
    }

    if (official.id === 'get_ical_export') {
      const objectId = String(input.query?.objectId ?? '');
      const document = this.state.occupancyByObjectId[objectId] ?? {
        prodid: '-//Sutochno//Occupancy//RU',
        calscale: 'GREGORIAN',
        events: [],
      };
      return {
        status: 200,
        body: { ics: serializeSutochnoIcal(document), document: structuredClone(document) },
        retryable: false,
        officialMethod: 'get_ical_export',
      };
    }

    if (official.id === 'publish_ical_import_feed') {
      return this.publishImport(input);
    }

    if (official.id === 'bind_sync_key') {
      return this.bindSyncKey(input.body);
    }

    return {
      status: 404,
      body: { error: 'method_not_in_official_contract' },
      retryable: false,
      officialMethod: 'rejected_not_in_contract',
      code: SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE,
    };
  }

  private publishImport(input: SimulatedSutochnoRequest): SimulatedSutochnoResponse {
    const objectId = String(input.query?.objectId ?? asRecord(input.body).objectId ?? '');
    const payload = asRecord(input.body);
    const occupancy = payload.events
      ? payload
      : typeof payload.ics === 'string'
        ? parseSutochnoIcal(payload.ics)
        : payload.document;
    const invented = inventedSutochnoWriteFields(occupancy);
    const schema = validateSutochnoOccupancyDocument(occupancy);
    if (!schema.valid || invented.length > 0) {
      return {
        status: 400,
        body: { errors: [...schema.errors, ...invented] },
        retryable: false,
        officialMethod: 'publish_ical_import_feed',
        code: SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE === invented[0]
          ? SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE
          : 'sutochno_schema_invalid',
      };
    }
    const document = assertSutochnoOccupancyDocument(occupancy);
    try {
      assertMassAvailabilityConfirmed(document, input.safety);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'sutochno_mass_close_unconfirmed';
      return {
        status: 400,
        body: { error: code },
        retryable: false,
        officialMethod: 'publish_ical_import_feed',
        code,
      };
    }

    const active = document.events.filter((event) => event.status !== 'CANCELLED');
    const uids = new Set<string>();
    for (const event of active) {
      if (uids.has(event.uid)) {
        return {
          status: 400,
          body: { error: 'duplicate_uid', uid: event.uid },
          retryable: false,
          officialMethod: 'publish_ical_import_feed',
          code: 'sutochno_schema_invalid',
        };
      }
      uids.add(event.uid);
    }
    const listing = this.state.listings.find((item) => item.objectId === objectId);
    if (!listing || !listing.publishedOnSutochno) return {status:409,body:{error:'object_not_published'},retryable:false,officialMethod:'publish_ical_import_feed',code:SUTOCHNO_UNPUBLISHED_OBJECT_CODE};
    if (listing.objectKind === 'apartment') {
      for (let i = 0; i < active.length; i += 1) {
        for (let j = i + 1; j < active.length; j += 1) {
          if (sutochnoHalfOpenRangesOverlap(
            active[i].dtstart,
            active[i].dtend,
            active[j].dtstart,
            active[j].dtend,
          )) {
            return {
              status: 409,
              body: { error: 'occupancy_overlap' },
              retryable: false,
              officialMethod: 'publish_ical_import_feed',
              code: SUTOCHNO_OCCUPANCY_OVERLAP_CODE,
            };
          }
        }
      }
    }

    this.state.occupancyByObjectId[objectId] = structuredClone(document);
    return {
      status: 200,
      body: { ics: serializeSutochnoIcal(document), document: structuredClone(document), wroteReal: false },
      retryable: false,
      officialMethod: 'publish_ical_import_feed',
    };
  }

  private bindSyncKey(body: unknown): SimulatedSutochnoResponse {
    const binding = asRecord(body) as SutochnoSyncKeyBinding;
    if(typeof binding.objectId!=='string'||!binding.objectId||typeof binding.propertyId!=='string'||!binding.propertyId||typeof binding.syncKey!=='string'||!binding.syncKey)return {status:400,body:{error:'invalid_binding'},retryable:false,officialMethod:'bind_sync_key',code:'sutochno_schema_invalid'};
    const listing = this.state.listings.find((item) => item.objectId === binding.objectId);
    if (!listing || listing.publishedOnSutochno !== true) {
      return {
        status: 409,
        body: { error: 'object_not_published' },
        retryable: false,
        officialMethod: 'bind_sync_key',
        code: SUTOCHNO_UNPUBLISHED_OBJECT_CODE,
      };
    }
    if (listing.objectKind !== binding.objectKind) {
      return {
        status: 409,
        body: { error: 'object_kind_mismatch' },
        retryable: false,
        officialMethod: 'bind_sync_key',
        code: SUTOCHNO_UNPUBLISHED_OBJECT_CODE,
      };
    }
    const existing = this.state.bindingsByObjectId[binding.objectId];
    if (existing && (existing.syncKey !== binding.syncKey || existing.propertyId !== binding.propertyId)) {
      return {
        status: 409,
        body: { error: 'one_channel_manager_only' },
        retryable: false,
        officialMethod: 'bind_sync_key',
        code: SUTOCHNO_ONE_CM_CODE,
      };
    }
    const hotelId=listing.hotelId??null;
    if ((binding.hotelId!=null&&binding.hotelId!==hotelId)||(listing.objectKind==='hotel_category'&&!hotelId))return {status:409,body:{error:'hotel_scope_conflict'},retryable:false,officialMethod:'bind_sync_key',code:SUTOCHNO_ONE_CM_CODE};
    if (listing.objectKind === 'hotel_category' && hotelId) {
      const hotelKeys = Object.values(this.state.bindingsByObjectId)
        .filter((item) => this.state.listings.some(l=>l.objectId===item.objectId&&l.hotelId===hotelId))
        .map((item) => item.syncKey);
      if (hotelKeys.length > 0 && hotelKeys.some((key) => key !== binding.syncKey)) {
        return {
          status: 409,
          body: { error: 'hotel_requires_shared_sync_key' },
          retryable: false,
          officialMethod: 'bind_sync_key',
          code: SUTOCHNO_ONE_CM_CODE,
        };
      }
    }
    const stored={...binding,hotelId};
    this.state.bindingsByObjectId[binding.objectId] = structuredClone(stored);
    return {
      status: 200,
      body: { binding: structuredClone(stored), wroteReal: false },
      retryable: false,
      officialMethod: 'bind_sync_key',
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function rejectSutochnoSecondTariff(): never {
  throw Object.assign(
    new Error('Суточно.ру принимает только один тариф. Второй тариф в публичном контракте отсутствует.'),
    { code: SUTOCHNO_ONE_TARIFF_CODE },
  );
}

export function rejectSutochnoUnofficialPath(id: string): never {
  return rejectUnofficialSutochnoMethod(id);
}
