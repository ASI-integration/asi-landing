/**
 * In-memory Avito transport. Speaks only official methods. Never opens a socket.
 * Write bodies are checked by the pinned OpenAPI validator, not by adapter types.
 */
import {
  AVITO_ACCOUNT_SCOPE_MISMATCH_CODE,
  AVITO_DISCONNECTED_CODE,
  AVITO_INTERVAL_OVERLAP_CODE,
  AVITO_METHOD_NOT_IN_CONTRACT_CODE,
  AVITO_OCCUPANCY_OVERLAP_CODE,
  AVITO_OFFICIAL_METHODS,
  AVITO_OFFLINE_CLOCK_DATE,
  AVITO_RATE_LIMIT_CODE,
  AVITO_RETRYABLE_UPSTREAM_CODE,
  AVITO_SCHEMA_INVALID_CODE,
  avitoExclusiveEndDays,
  avitoHalfOpenRangesOverlap,
  avitoHalfOpenSpansOverlap,
  avitoInclusiveEndDays,
  avitoYearAheadEnd,
  rejectUnofficialAvitoMethod,
  type AvitoOfficialBaseParams,
  type AvitoOfficialBooking,
  type AvitoOfficialIntervalItem,
  type AvitoOfficialIntervalsBody,
  type AvitoOfficialItem,
  type AvitoOfficialMethodId,
  type AvitoOfficialOccupancyBody,
  type AvitoOfficialPriceItem,
  type AvitoOfficialPricesBody,
} from './channel-manager-avito-contract';
import {
  inventedAvitoWriteFields,
  validateAvitoWritePayload,
  type AvitoWriteOperationId,
} from './channel-manager-avito-schema-validator';

export type SimulatedAvitoIntervalState = {
  intervals: AvitoOfficialIntervalItem[];
  source?: string | null;
  yearAheadClose: true;
  yearAheadFrom: string;
  yearAheadUntil: string;
};

export type SimulatedAvitoAccountState = {
  asiAccountId: string;
  avitoUserId: number;
  items: AvitoOfficialItem[];
  bookingsByItemId: Record<string, AvitoOfficialBooking[]>;
  occupancyByItemId: Record<string, AvitoOfficialOccupancyBody>;
  pricesByItemId: Record<string, AvitoOfficialPriceItem[]>;
  intervalsByItemId: Record<string, SimulatedAvitoIntervalState>;
  baseByItemId: Record<string, AvitoOfficialBaseParams>;
  balancePenny: number;
};

export type SimulatedAvitoRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  asiAccountId: string;
  avitoUserId: number;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

export type SimulatedAvitoResponse = {
  status: number;
  body: unknown;
  retryable: boolean;
  retryAfterMs?: number;
  officialMethod: AvitoOfficialMethodId | 'rejected_not_in_contract';
  code?: string;
};

export type SimulatedAvitoTransportOptions = {
  asiAccountId: string;
  avitoUserId: number;
  seed?: Partial<Omit<SimulatedAvitoAccountState, 'asiAccountId' | 'avitoUserId'>>;
  maxCallsPerWindow?: number;
  nowDate?: string;
};

type RouteMatch = {
  id: AvitoOfficialMethodId;
  params: Record<string, string>;
};

const PATH_PATTERNS: Array<{
  id: AvitoOfficialMethodId;
  http: string;
  pattern: RegExp;
  keys: string[];
}> = [
  { id: 'oauth_token', http: 'POST', pattern: /^\/token\/?$/, keys: [] },
  { id: 'get_items', http: 'GET', pattern: /^\/core\/v1\/items$/, keys: [] },
  { id: 'get_item', http: 'GET', pattern: /^\/core\/v1\/accounts\/([^/]+)\/items\/([^/]+)\/?$/, keys: ['user_id', 'item_id'] },
  { id: 'get_realty_bookings', http: 'GET', pattern: /^\/realty\/v1\/accounts\/([^/]+)\/items\/([^/]+)\/bookings$/, keys: ['user_id', 'item_id'] },
  { id: 'put_bookings_info', http: 'POST', pattern: /^\/core\/v1\/accounts\/([^/]+)\/items\/([^/]+)\/bookings$/, keys: ['user_id', 'item_id'] },
  { id: 'post_realty_prices', http: 'POST', pattern: /^\/realty\/v1\/accounts\/([^/]+)\/items\/([^/]+)\/prices$/, keys: ['user_id', 'item_id'] },
  { id: 'post_realty_intervals', http: 'POST', pattern: /^\/realty\/v1\/items\/intervals$/, keys: [] },
  { id: 'post_realty_base', http: 'POST', pattern: /^\/realty\/v1\/items\/([^/]+)\/base$/, keys: ['item_id'] },
  { id: 'get_account_self', http: 'GET', pattern: /^\/core\/v1\/accounts\/self$/, keys: [] },
  { id: 'get_account_balance', http: 'GET', pattern: /^\/core\/v1\/accounts\/([^/]+)\/balance$/, keys: ['user_id'] },
];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function matchRoute(method: string, path: string): RouteMatch | null {
  for (const item of PATH_PATTERNS) {
    if (item.http !== method) continue;
    const matched = item.pattern.exec(path);
    if (!matched) continue;
    const params: Record<string, string> = {};
    item.keys.forEach((key, index) => {
      params[key] = matched[index + 1] ?? '';
    });
    return { id: item.id, params };
  }
  return null;
}

function inDateWindow(checkIn: string, checkOut: string, start: string, end: string): boolean {
  return checkIn <= end && checkOut > start;
}

function schemaError(operationId: AvitoWriteOperationId, body: unknown): SimulatedAvitoResponse | null {
  const result = validateAvitoWritePayload(operationId, body);
  const invented = inventedAvitoWriteFields(operationId, body);
  if (result.valid && invented.length === 0) return null;
  return {
    status: 422,
    body: {
      error: {
        code: 422,
        message: 'Validation error',
        fields: { schema: [...result.errors, ...invented] },
      },
    },
    retryable: false,
    officialMethod: operationId === 'putBookingsInfo'
      ? 'put_bookings_info'
      : operationId === 'postRealtyPrices'
        ? 'post_realty_prices'
        : operationId === 'putIntervals'
          ? 'post_realty_intervals'
          : 'post_realty_base',
    code: AVITO_SCHEMA_INVALID_CODE,
  };
}

function occupancySelfOverlap(bookings: Array<{ date_start: string; date_end: string }>): boolean {
  return avitoHalfOpenSpansOverlap(bookings);
}

export class SimulatedAvitoTransport {
  readonly networkCalls = 0;
  readonly realApi = false as const;
  private readonly accounts = new Map<string, SimulatedAvitoAccountState>();
  private readonly homeKey: string;
  private readonly maxCallsPerWindow: number;
  private readonly nowDate: string;
  private callCount = 0;
  private revision=0;
  private windowStartMs = 0;
  private windowCallCount = 0;
  private disconnected = false;
  private forceNextStatus: number | null = null;
  private readonly journal: SimulatedAvitoRequest[] = [];

  constructor(options: SimulatedAvitoTransportOptions) {
    this.homeKey = this.key(options.asiAccountId, options.avitoUserId);
    this.maxCallsPerWindow = options.maxCallsPerWindow ?? 40;
    this.nowDate = options.nowDate ?? AVITO_OFFLINE_CLOCK_DATE;
    this.accounts.set(this.homeKey, {
      asiAccountId: options.asiAccountId,
      avitoUserId: options.avitoUserId,
      items: clone(options.seed?.items ?? []),
      bookingsByItemId: clone(options.seed?.bookingsByItemId ?? {}),
      occupancyByItemId: clone(options.seed?.occupancyByItemId ?? {}),
      pricesByItemId: clone(options.seed?.pricesByItemId ?? {}),
      intervalsByItemId: clone(options.seed?.intervalsByItemId ?? {}),
      baseByItemId: clone(options.seed?.baseByItemId ?? {}),
      balancePenny: options.seed?.balancePenny ?? 0,
    });
  }

  get snapshotRevision():number{return this.revision;}
  /** Wait before a new read rather than counting a rejected HTTP-like call. */
  readSlotWaitMs():number{
    const elapsed=Date.now()-this.windowStartMs;
    return this.windowCallCount>=this.maxCallsPerWindow&&elapsed>=0&&elapsed<1000?1000-elapsed:0;
  }
  get simulatedCallCount(): number {
    return this.callCount;
  }

  getRequestJournal(): SimulatedAvitoRequest[] {
    return this.journal.map((item) => clone(item));
  }

  disconnect(): void {
    this.disconnected = true;
    this.revision++;
  }

  reconnect(): void {
    this.disconnected = false;
    this.revision++;
  }

  forceUpstreamStatus(status: number | null): void {
    this.forceNextStatus = status;
  }

  seedBooking(itemId: number, booking: AvitoOfficialBooking): void {
    const state = this.requireHome();
    const key = String(itemId);
    const current = state.bookingsByItemId[key] ?? [];
    state.bookingsByItemId[key] = [...current.filter((row) => row.avito_booking_id !== booking.avito_booking_id), clone(booking)];
    this.revision++;
  }

  request(input: SimulatedAvitoRequest): SimulatedAvitoResponse {
    this.callCount += 1;
    this.journal.push(clone(input));
    if (this.disconnected) {
      return {
        status: 503,
        body: { error: { code: AVITO_DISCONNECTED_CODE, message: 'Simulated Avito transport disconnected.' } },
        retryable: true,
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_DISCONNECTED_CODE,
      };
    }
    if (input.asiAccountId !== this.requireHome().asiAccountId || input.avitoUserId !== this.requireHome().avitoUserId) {
      return {
        status: 403,
        body: { error: { code: AVITO_ACCOUNT_SCOPE_MISMATCH_CODE, message: 'Avito account isolation violation.' } },
        retryable: false,
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_ACCOUNT_SCOPE_MISMATCH_CODE,
      };
    }
    const routeScope=matchRoute(input.method,input.path);
    if(routeScope?.params.user_id&&Number(routeScope.params.user_id)!==this.requireHome().avitoUserId)return this.scopeError();
    const now = Date.now();
    if (this.windowCallCount === 0 || now - this.windowStartMs >= 1000 || now < this.windowStartMs) {
      this.windowStartMs = now;
      this.windowCallCount = 0;
    }
    if (this.windowCallCount >= this.maxCallsPerWindow) {
      return {
        status: 429,
        body: { error: { code: AVITO_RATE_LIMIT_CODE, message: 'Simulated Avito rate limit.' } },
        retryable: true,
        retryAfterMs: Math.max(1, 1000 - (now - this.windowStartMs)),
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_RATE_LIMIT_CODE,
      };
    }
    this.windowCallCount += 1;
    if (this.forceNextStatus === 500) {
      this.forceNextStatus = null;
      return {
        status: 500,
        body: { error: 'Internal Server Error' },
        retryable: true,
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_RETRYABLE_UPSTREAM_CODE,
      };
    }


    const route = matchRoute(input.method, input.path);
    if (!route) {
      return {
        status: 404,
        body: { error: { code: AVITO_METHOD_NOT_IN_CONTRACT_CODE, message: `${input.method} ${input.path}` } },
        retryable: false,
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_METHOD_NOT_IN_CONTRACT_CODE,
      };
    }
    const spec = AVITO_OFFICIAL_METHODS.find((item) => item.id === route.id);
    if (!spec || spec.schemaCompleteness === 'method_confirmed_payload_incomplete' && !spec.usedByOfflineAdapter) {
      rejectUnofficialAvitoMethod(route.id);
    }
    const result=this.dispatch(route, input);
    if(input.method!=='GET'&&result.status>=200&&result.status<300)this.revision++;
    return result;
  }

  private dispatch(route: RouteMatch, input: SimulatedAvitoRequest): SimulatedAvitoResponse {
    const state = this.requireHome();
    if (route.params.user_id && Number(route.params.user_id) !== state.avitoUserId) {
      return this.scopeError();
    }
    switch (route.id) {
      case 'oauth_token':
        return {
          status: 403,
          body: { error: { code: 'credentials_owner_gate', message: 'Offline circuit does not mint Avito tokens.' } },
          retryable: false,
          officialMethod: route.id,
          code: 'credentials_owner_gate',
        };
      case 'get_account_self':
        return this.ok(route.id, { id: state.avitoUserId });
      case 'get_account_balance':
        return this.ok(route.id, { balance: state.balancePenny });
      case 'get_items': {
        const page=Number(input.query?.page??1),perPage=Number(input.query?.per_page??50);
        if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(perPage)||perPage<1||perPage>100)return {status:400,body:{error:'invalid_pagination'},retryable:false,officialMethod:route.id};
        return this.ok(route.id,{meta:{page,per_page:perPage},resources:clone(state.items.slice((page-1)*perPage,page*perPage))});
      }
      case 'get_item': {
        const item = state.items.find((row) => String(row.id) === route.params.item_id);
        if (!item) return { status: 404, body: { error: { code: 'item_not_found' } }, retryable: false, officialMethod: route.id };
        return this.ok(route.id, clone(item));
      }
      case 'get_realty_bookings': {
        const start = String(input.query?.date_start ?? '');
        const end = String(input.query?.date_end ?? '');
        const withUnpaid = Boolean(input.query?.with_unpaid);
        const rows = (state.bookingsByItemId[route.params.item_id] ?? []).filter((booking) => {
          if (!inDateWindow(booking.check_in, booking.check_out, start, end)) return false;
          if (!withUnpaid && booking.status === 'pending') return false;
          return true;
        });
        return this.ok(route.id, { bookings: clone(rows) });
      }
      case 'put_bookings_info':
        return this.writeOccupancy(route, input.body);
      case 'post_realty_prices':
        return this.writePrices(route, input.body);
      case 'post_realty_intervals':
        return this.writeIntervals(input.body);
      case 'post_realty_base':
        return this.writeBase(route, input.body);
      default:
        rejectUnofficialAvitoMethod(route.id);
    }
  }

  snapshot(): SimulatedAvitoAccountState {
    return clone(this.requireHome());
  }

  private writeOccupancy(route: RouteMatch, body: unknown): SimulatedAvitoResponse {
    const invalid = schemaError('putBookingsInfo', body);
    if (invalid) return invalid;
    const payload = body as AvitoOfficialOccupancyBody;
    if (occupancySelfOverlap(payload.bookings ?? [])) {
      return {
        status: 422,
        body: { error: { code: 422, message: 'Occupancy intervals overlap' } },
        retryable: false,
        officialMethod: 'put_bookings_info',
        code: AVITO_SCHEMA_INVALID_CODE,
      };
    }
    const paid = (this.requireHome().bookingsByItemId[route.params.item_id] ?? [])
      .filter((booking) => booking.status === 'active');
    const overlapsPaid = (payload.bookings ?? []).some((interval) => paid.some((booking) => (
      avitoHalfOpenRangesOverlap(interval.date_start, interval.date_end, booking.check_in, booking.check_out)
    )));
    if (overlapsPaid) {
      return {
        status: 409,
        body: { error: { code: 409, message: 'На заданные даты есть оплаченные брони' } },
        retryable: false,
        officialMethod: 'put_bookings_info',
        code: AVITO_OCCUPANCY_OVERLAP_CODE,
      };
    }
    this.requireHome().occupancyByItemId[route.params.item_id] = clone(payload);
    return this.ok('put_bookings_info', { result: 'success' });
  }

  private writePrices(route: RouteMatch, body: unknown): SimulatedAvitoResponse {
    const invalid = schemaError('postRealtyPrices', body);
    if (invalid) return invalid;
    const payload = body as AvitoOfficialPricesBody;
    const itemId = route.params.item_id;
    const pricesByDay = new Map<string, AvitoOfficialPriceItem>();
    for (const row of this.requireHome().pricesByItemId[itemId] ?? []) {
      for (const date of avitoInclusiveEndDays(row.date_from, row.date_to)) {
        pricesByDay.set(date, {...row, date_from: date, date_to: date});
      }
    }
    for (const row of payload.prices ?? []) {
      for (const date of avitoInclusiveEndDays(row.date_from, row.date_to)) {
        pricesByDay.set(date, {...pricesByDay.get(date), ...row, date_from: date, date_to: date});
      }
    }
    this.requireHome().pricesByItemId[itemId] = clone([...pricesByDay.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([,row]) => row));
    const priceDays = new Set((payload.prices ?? []).flatMap((row) => avitoInclusiveEndDays(row.date_from, row.date_to)));
    const bookings = this.requireHome().bookingsByItemId[itemId] ?? [];
    this.requireHome().bookingsByItemId[itemId] = bookings.map((booking) => {
      if (booking.status !== 'pending') return booking;
      const occupied = avitoExclusiveEndDays(booking.check_in, booking.check_out);
      if (occupied.some((day) => priceDays.has(day))) {
        return { ...booking, status: 'overbook' };
      }
      return booking;
    });
    return this.ok('post_realty_prices', { result: 'success' });
  }

  private writeIntervals(body: unknown): SimulatedAvitoResponse {
    const invalid = schemaError('putIntervals', body);
    if (invalid) return invalid;
    const payload = body as AvitoOfficialIntervalsBody;
    const itemId = String(payload.item_id ?? '');
    if (!itemId) {
      return {
        status: 400,
        body: { error: { code: 'item_id_required' } },
        retryable: false,
        officialMethod: 'post_realty_intervals',
      };
    }
    const intervals = payload.intervals ?? [];
    if (avitoHalfOpenSpansOverlap(intervals)) {
      return {
        status: 400,
        body: { error: { code: 400, message: 'Intervals overlap' } },
        retryable: false,
        officialMethod: 'post_realty_intervals',
        code: AVITO_INTERVAL_OVERLAP_CODE,
      };
    }
    this.requireHome().intervalsByItemId[itemId] = {
      intervals: clone(intervals),
      source: payload.source ?? null,
      yearAheadClose: true,
      yearAheadFrom: this.nowDate,
      yearAheadUntil: avitoYearAheadEnd(this.nowDate),
    };
    return this.ok('post_realty_intervals', { result: 'success' });
  }

  private writeBase(route: RouteMatch, body: unknown): SimulatedAvitoResponse {
    const invalid = schemaError('postBaseParams', body);
    if (invalid) return invalid;
    this.requireHome().baseByItemId[route.params.item_id] = clone(body as AvitoOfficialBaseParams);
    return this.ok('post_realty_base', { result: 'success' });
  }

  private ok(id: AvitoOfficialMethodId, body: unknown): SimulatedAvitoResponse {
    return { status: 200, body, retryable: false, officialMethod: id };
  }

  private scopeError(): SimulatedAvitoResponse {
    return {
      status: 403,
      body: { error: { code: AVITO_ACCOUNT_SCOPE_MISMATCH_CODE, message: 'Avito user_id does not match isolated account.' } },
      retryable: false,
      officialMethod: 'rejected_not_in_contract',
      code: AVITO_ACCOUNT_SCOPE_MISMATCH_CODE,
    };
  }

  private requireHome(): SimulatedAvitoAccountState {
    const state = this.accounts.get(this.homeKey);
    if (!state) throw new Error('simulated_avito_account_missing');
    return state;
  }

  private key(asiAccountId: string, avitoUserId: number): string {
    return `${asiAccountId}\0${avitoUserId}`;
  }
}

export function occupancyBlockedDates(body: AvitoOfficialOccupancyBody | undefined): string[] {
  return [...new Set((body?.bookings ?? []).flatMap((row) => avitoExclusiveEndDays(row.date_start, row.date_end)))].sort();
}

export function intervalOpenDates(state: SimulatedAvitoIntervalState | undefined): string[] {
  return [...new Set((state?.intervals ?? [])
    .filter((row) => row.open > 0)
    .flatMap((row) => avitoExclusiveEndDays(row.date_start, row.date_end)))].sort();
}
