/**
 * In-memory Avito transport. Speaks only official methods. Never opens a socket.
 */
import {
  AVITO_ACCOUNT_SCOPE_MISMATCH_CODE,
  AVITO_DISCONNECTED_CODE,
  AVITO_METHOD_NOT_IN_CONTRACT_CODE,
  AVITO_OFFICIAL_METHODS,
  AVITO_RATE_LIMIT_CODE,
  AVITO_RETRYABLE_UPSTREAM_CODE,
  rejectUnofficialAvitoMethod,
  type AvitoOfficialBooking,
  type AvitoOfficialInterval,
  type AvitoOfficialItem,
  type AvitoOfficialMethodId,
  type AvitoOfficialPricePeriod,
} from './channel-manager-avito-contract';

export type SimulatedAvitoAccountState = {
  asiAccountId: string;
  avitoUserId: number;
  items: AvitoOfficialItem[];
  bookingsByItemId: Record<string, AvitoOfficialBooking[]>;
  blockedDatesByItemId: Record<string, string[]>;
  pricesByItemId: Record<string, AvitoOfficialPricePeriod[]>;
  intervalsByItemId: Record<string, AvitoOfficialInterval[]>;
  minStayByItemId: Record<string, number>;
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

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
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

export class SimulatedAvitoTransport {
  readonly networkCalls = 0;
  readonly realApi = false as const;
  private readonly accounts = new Map<string, SimulatedAvitoAccountState>();
  private readonly homeKey: string;
  private readonly maxCallsPerWindow: number;
  private callCount = 0;
  private disconnected = false;
  private forceNextStatus: number | null = null;
  private readonly journal: SimulatedAvitoRequest[] = [];

  constructor(options: SimulatedAvitoTransportOptions) {
    this.homeKey = this.key(options.asiAccountId, options.avitoUserId);
    this.maxCallsPerWindow = options.maxCallsPerWindow ?? 40;
    this.accounts.set(this.homeKey, {
      asiAccountId: options.asiAccountId,
      avitoUserId: options.avitoUserId,
      items: clone(options.seed?.items ?? []),
      bookingsByItemId: clone(options.seed?.bookingsByItemId ?? {}),
      blockedDatesByItemId: clone(options.seed?.blockedDatesByItemId ?? {}),
      pricesByItemId: clone(options.seed?.pricesByItemId ?? {}),
      intervalsByItemId: clone(options.seed?.intervalsByItemId ?? {}),
      minStayByItemId: clone(options.seed?.minStayByItemId ?? {}),
      balancePenny: options.seed?.balancePenny ?? 0,
    });
  }

  get simulatedCallCount(): number {
    return this.callCount;
  }

  getRequestJournal(): SimulatedAvitoRequest[] {
    return this.journal.map((item) => clone(item));
  }

  disconnect(): void {
    this.disconnected = true;
  }

  reconnect(): void {
    this.disconnected = false;
  }

  forceUpstreamStatus(status: number | null): void {
    this.forceNextStatus = status;
  }

  seedBooking(itemId: number, booking: AvitoOfficialBooking): void {
    const state = this.requireHome();
    const key = String(itemId);
    const current = state.bookingsByItemId[key] ?? [];
    state.bookingsByItemId[key] = [...current.filter((row) => row.avito_booking_id !== booking.avito_booking_id), clone(booking)];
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
    if (this.callCount > this.maxCallsPerWindow) {
      return {
        status: 429,
        body: { error: { code: AVITO_RATE_LIMIT_CODE, message: 'Simulated Avito rate limit.' } },
        retryable: true,
        retryAfterMs: 1000,
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_RATE_LIMIT_CODE,
      };
    }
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
    if (input.asiAccountId !== this.requireHome().asiAccountId || input.avitoUserId !== this.requireHome().avitoUserId) {
      return {
        status: 403,
        body: { error: { code: AVITO_ACCOUNT_SCOPE_MISMATCH_CODE, message: 'Avito account isolation violation.' } },
        retryable: false,
        officialMethod: 'rejected_not_in_contract',
        code: AVITO_ACCOUNT_SCOPE_MISMATCH_CODE,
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
    return this.dispatch(route, input);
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
      case 'get_items':
        return this.ok(route.id, {
          meta: { page: Number(input.query?.page ?? 1), per_page: Number(input.query?.per_page ?? 50) },
          resources: clone(state.items),
        });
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
      case 'put_bookings_info': {
        const dates = this.readBlockedDates(input.body);
        state.blockedDatesByItemId[route.params.item_id] = [...new Set(dates)].sort();
        return this.ok(route.id, { result: 'success' });
      }
      case 'post_realty_prices': {
        const periods = this.readPricePeriods(input.body);
        state.pricesByItemId[route.params.item_id] = periods;
        return this.ok(route.id, { result: 'success' });
      }
      case 'post_realty_intervals': {
        const itemId = String(asRecord(input.body).item_id ?? route.params.item_id ?? '');
        const intervals = this.readIntervals(input.body);
        if (!itemId) {
          return {
            status: 400,
            body: { error: { code: 'item_id_required' } },
            retryable: false,
            officialMethod: route.id,
          };
        }
        state.intervalsByItemId[itemId] = intervals;
        return this.ok(route.id, { result: 'success' });
      }
      case 'post_realty_base': {
        const minStay = Number(asRecord(input.body).min_stay_days);
        if (!Number.isFinite(minStay) || minStay < 1) {
          return {
            status: 400,
            body: { error: { code: 'min_stay_days_required' } },
            retryable: false,
            officialMethod: route.id,
          };
        }
        state.minStayByItemId[route.params.item_id] = minStay;
        return this.ok(route.id, { result: 'success' });
      }
      default:
        rejectUnofficialAvitoMethod(route.id);
    }
  }

  snapshot(): SimulatedAvitoAccountState {
    return clone(this.requireHome());
  }

  private readBlockedDates(body: unknown): string[] {
    const bookings = asRecord(body).bookings;
    if (!Array.isArray(bookings)) return [];
    return bookings.flatMap((row) => {
      if (typeof row === 'string') return [row];
      const rec = asRecord(row);
      if (typeof rec.date === 'string') return [rec.date];
      return [];
    });
  }

  private readPricePeriods(body: unknown): AvitoOfficialPricePeriod[] {
    const periods = asRecord(body).periods;
    if (!Array.isArray(periods)) return [];
    return periods.flatMap((row) => {
      const rec = asRecord(row);
      if (typeof rec.date_from !== 'string') return [];
      return [{
        date_from: rec.date_from,
        date_to: typeof rec.date_to === 'string' ? rec.date_to : undefined,
        price: typeof rec.price === 'number' ? rec.price : undefined,
        extra_guest_fee: typeof rec.extra_guest_fee === 'number' ? rec.extra_guest_fee : undefined,
        minimal_duration: typeof rec.minimal_duration === 'number' ? rec.minimal_duration : undefined,
      }];
    });
  }

  private readIntervals(body: unknown): AvitoOfficialInterval[] {
    const intervals = asRecord(body).intervals;
    if (!Array.isArray(intervals)) return [];
    return intervals.flatMap((row) => {
      const rec = asRecord(row);
      if (typeof rec.date_from !== 'string' || typeof rec.date_to !== 'string') return [];
      return [{ date_from: rec.date_from, date_to: rec.date_to }];
    });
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
