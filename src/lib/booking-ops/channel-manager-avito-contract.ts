/**
 * Official Avito short-term-rent contract used by the offline Live Core adapter.
 *
 * Pinned OpenAPI: src/lib/booking-ops/avito-str-spec/avito-str-openapi.json
 * Provenance: src/lib/booking-ops/avito-str-spec/provenance.json
 *
 * This module records confirmed methods and honest gaps. It does not invent
 * endpoints, booking-webhook streams, GET prices, GET calendar, a full
 * booking payout ledger, or a short-term-rent category id.
 */
import provenanceJson from './avito-str-spec/provenance.json';

export const AVITO_OFFICIAL_DOCS = {
  catalog: 'https://developers.avito.ru/api-catalog',
  str: 'https://developers.avito.ru/api-catalog/str/documentation',
  applications: 'https://developers.avito.ru/applications',
  developers: 'https://www.avito.ru/developers',
  apiBase: 'https://api.avito.ru',
} as const;

export const AVITO_OFFICIAL_SCOPES = [
  'short_term_rent:read',
  'short_term_rent:write',
  'items:info',
  'user:read',
  'user_balance:read',
  'user_operations:read',
  'messenger:read',
  'messenger:write',
] as const;

export type AvitoOfficialScope = (typeof AVITO_OFFICIAL_SCOPES)[number];

export type AvitoSchemaCompleteness = 'confirmed' | 'method_confirmed_payload_incomplete';

export type AvitoOfficialMethod = {
  id: string;
  spec: string;
  http: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  operationId: string;
  purpose: string;
  schemaCompleteness: AvitoSchemaCompleteness;
  usedByOfflineAdapter: boolean;
  realCallAllowed: false;
};

export const AVITO_OFFICIAL_METHODS = [
  {
    id: 'oauth_token',
    spec: 'Авторизация.json',
    http: 'POST',
    path: '/token/',
    operationId: 'oauth_token',
    purpose: 'OAuth access token (client_credentials or authorization_code). Token TTL 24h.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: false,
    realCallAllowed: false,
  },
  {
    id: 'get_items',
    spec: 'Объявления.json',
    http: 'GET',
    path: '/core/v1/items',
    operationId: 'getItems',
    purpose: 'List account listings. Category filter is not assumed: STR category id is not in this contract.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'get_item',
    spec: 'Объявления.json',
    http: 'GET',
    path: '/core/v1/accounts/{user_id}/items/{item_id}',
    operationId: 'getItem',
    purpose: 'Read one listing by Avito item id.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'get_realty_bookings',
    spec: 'Краткосрочнаяаренда.json',
    http: 'GET',
    path: '/realty/v1/accounts/{user_id}/items/{item_id}/bookings',
    operationId: 'getRealtyBookings',
    purpose: 'Read bookings for a listing. Query: date_start, date_end (required), with_unpaid.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'put_bookings_info',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/core/v1/accounts/{user_id}/items/{item_id}/bookings',
    operationId: 'putBookingsInfo',
    purpose: 'Fill occupancy calendar. Body: bookings[{date_start,date_end,type,comment}], source. date_end is exclusive (open end). 409 if overlap with a paid Avito booking.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_realty_prices',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/realty/v1/accounts/{user_id}/items/{item_id}/prices',
    operationId: 'postRealtyPrices',
    purpose: 'Update night_price / extra_guest_fee / minimal_duration for date_from..date_to inclusive via body.prices. Unconfirmed bookings on those dates become overbook. No official GET prices.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_realty_intervals',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/realty/v1/items/intervals',
    operationId: 'putIntervals',
    purpose: 'Write availability intervals [{date_start,date_end,open}] plus item_id and source. date_end is exclusive. Overlaps are forbidden; adjacent date_end/date_start is allowed. Missing intervals for 365 nights ahead are closed. Empty list closes sales for a year. No official GET intervals.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_realty_base',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/realty/v1/items/{item_id}/base',
    operationId: 'postBaseParams',
    purpose: 'Set base params: minimal_duration, night_price, extra_guest_fee, extra_guest_threshold, instant, refund, discount, fees.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'get_account_self',
    spec: 'Информацияопользователе.json',
    http: 'GET',
    path: '/core/v1/accounts/self',
    operationId: 'getAccountSelf',
    purpose: 'Read the authorized Avito user.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'get_account_balance',
    spec: 'Информацияопользователе.json',
    http: 'GET',
    path: '/core/v1/accounts/{user_id}/balance',
    operationId: 'getAccountBalance',
    purpose: 'Avito account balance. This is not an STR booking payout ledger.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_operations_history',
    spec: 'Информацияопользователе.json',
    http: 'POST',
    path: '/core/v1/accounts/operations_history',
    operationId: 'postOperationsHistory',
    purpose: 'Account operations history. Method exists; request/response fields are not fully captured here.',
    schemaCompleteness: 'method_confirmed_payload_incomplete',
    usedByOfflineAdapter: false,
    realCallAllowed: false,
  },
  {
    id: 'messenger_subscribe_webhook',
    spec: 'Мессенджер.json',
    http: 'POST',
    path: '/messenger/v3/webhook',
    operationId: 'messengerSubscribeWebhook',
    purpose: 'Subscribe to messenger webhooks. Not an STR booking event stream.',
    schemaCompleteness: 'method_confirmed_payload_incomplete',
    usedByOfflineAdapter: false,
    realCallAllowed: false,
  },
] as const satisfies readonly AvitoOfficialMethod[];

export type AvitoOfficialMethodId = (typeof AVITO_OFFICIAL_METHODS)[number]['id'];

export const AVITO_METHODS_NOT_IN_OFFICIAL_CONTRACT = [
  'str_booking_webhook',
  'get_realty_prices',
  'get_realty_calendar',
  'get_realty_intervals',
  'cancel_booking_dedicated',
  'str_commission_payout_split',
  'str_incremental_cursor',
  'str_category_id',
] as const;

export type AvitoMethodNotInContract = (typeof AVITO_METHODS_NOT_IN_OFFICIAL_CONTRACT)[number];

/** GET /realty/.../bookings status enum from OpenAPI. */
export const AVITO_OFFICIAL_BOOKING_STATUSES = ['active', 'canceled', 'pending'] as const;
export type AvitoOfficialBookingStatus = (typeof AVITO_OFFICIAL_BOOKING_STATUSES)[number];

/**
 * Documented write-side status from postRealtyPrices: unconfirmed bookings on
 * updated dates are moved to overbook. Not in the GET bookings enum.
 */
export const AVITO_DOCUMENTED_WRITE_EFFECT_STATUSES = ['overbook'] as const;
export type AvitoDocumentedWriteEffectStatus = (typeof AVITO_DOCUMENTED_WRITE_EFFECT_STATUSES)[number];

export type AvitoObservedBookingStatus =
  | AvitoOfficialBookingStatus
  | AvitoDocumentedWriteEffectStatus
  | 'unknown';

export const AVITO_OCCUPANCY_TYPES = ['manual', 'booking'] as const;
export type AvitoOccupancyType = (typeof AVITO_OCCUPANCY_TYPES)[number];

export type AvitoOfficialContact = {
  email?: string | null;
  name?: string | null;
  phone?: string | null;
};

/**
 * Official `safe_deposit` is the prepaid amount.
 * `tax` is Avito commission on that prepayment, not a tax and not a full stay payout split.
 */
export type AvitoOfficialSafeDeposit = {
  owner_amount?: number | null;
  tax?: number | null;
  total_amount?: number | null;
};

/** GET /realty/.../bookings item. Schema RealtyBooking. */
export type AvitoOfficialBooking = {
  avito_booking_id: number;
  base_price?: number | null;
  check_in: string;
  check_out: string;
  contact?: AvitoOfficialContact | null;
  guest_count?: number | null;
  nights?: number | null;
  safe_deposit?: AvitoOfficialSafeDeposit | null;
  status: AvitoOfficialBookingStatus | AvitoDocumentedWriteEffectStatus | string;
};

export type AvitoOfficialItem = {
  id: number;
  title?: string | null;
  address?: string | null;
  status?: string | null;
  url?: string | null;
  price?: number | null;
  category?: { id?: number | null; name?: string | null } | null;
};

export type AvitoOfficialOccupancyItem = {
  date_start: string;
  date_end: string;
  type?: AvitoOccupancyType | null;
  comment?: string | null;
};

/** POST putBookingsInfo body. date_end is exclusive: one occupied night is a two-day span. */
export type AvitoOfficialOccupancyBody = {
  bookings: AvitoOfficialOccupancyItem[];
  source?: string | null;
};

export type AvitoOfficialPriceItem = {
  date_from: string;
  date_to: string;
  night_price?: number;
  extra_guest_fee?: number;
  minimal_duration?: number;
};

/** POST postRealtyPrices body. date_to is inclusive. Amounts are integer rubles. */
export type AvitoOfficialPricesBody = {
  prices: AvitoOfficialPriceItem[];
};

export type AvitoOfficialIntervalItem = {
  date_start: string;
  date_end: string;
  open: number;
};

/**
 * POST putIntervals body. date_end is exclusive: one open night is a two-day span.
 * Intervals must not overlap; adjacent date_end/date_start is allowed.
 * Intervals omitted for 365 nights ahead are closed. Empty intervals close sales for a year.
 */
export type AvitoOfficialIntervalsBody = {
  item_id: number;
  intervals: AvitoOfficialIntervalItem[];
  source?: string | null;
};

/** ASI-only safety flag. It is not an Avito request field. */
export type AvitoYearAheadCloseSafety = {
  confirmYearAheadClose?: boolean;
};

export type AvitoOfficialDiscount = {
  percent: number;
  threshold: 3 | 7 | 30;
};

export type AvitoOfficialInstant = {
  active: boolean;
  max_days?: 30 | 60 | 90 | 120 | 150 | null;
  min_days?: 1 | 2 | 3 | 4 | 5 | null;
};

export type AvitoOfficialRefund = {
  days: 0 | 1 | 3 | 5 | 7 | 14;
};

export type AvitoOfficialBaseParams = {
  minimal_duration?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | null;
  night_price?: number | null;
  extra_guest_fee?: number | null;
  extra_guest_threshold?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | null;
  instant?: AvitoOfficialInstant | null;
  refund?: AvitoOfficialRefund | null;
  discount?: AvitoOfficialDiscount[];
  fees?: {
    cleaning?: { amount: number } | null;
    pets?: {
      allowed: boolean;
      amount: number;
      application: 'by_booking' | 'by_night';
    } | null;
  } | null;
};

export const AVITO_METHOD_NOT_IN_CONTRACT_CODE = 'method_not_in_official_contract';
export const AVITO_ACCOUNT_SCOPE_MISMATCH_CODE = 'account_scope_mismatch';
export const AVITO_RATE_LIMIT_CODE = 'avito_rate_limited';
export const AVITO_DISCONNECTED_CODE = 'avito_disconnected';
export const AVITO_RETRYABLE_UPSTREAM_CODE = 'avito_retryable_upstream';
export const AVITO_OCCUPANCY_OVERLAP_CODE = 'avito_occupancy_overlap';
export const AVITO_INTERVAL_OVERLAP_CODE = 'avito_interval_overlap';
export const AVITO_SCHEMA_INVALID_CODE = 'avito_schema_invalid';
export const AVITO_YEAR_AHEAD_CLOSE_UNCONFIRMED_CODE = 'avito_year_ahead_close_unconfirmed';
export const AVITO_YEAR_AHEAD_NIGHTS = 365;
export const AVITO_OFFLINE_CLOCK_DATE = '2026-12-01';

export const ASI_AVITO_PARTNER_ACCESS_REQUIREMENTS = {
  purpose: 'Official partner access for ASI Global as a multi-account short-term-rent channel manager.',
  liveEnabled: false,
  scrapingForbidden: true,
  personalKeysAreNotAChannelManager: true,
  specProvenance: provenanceJson,
  steps: [
    {
      id: 'legal_entity',
      required: true,
      summary: 'Юрлицо или ИП ASI Integration / ASI Global с профилем недвижимости на Авито.',
    },
    {
      id: 'paid_avito_tariff',
      required: true,
      summary: 'Платный профессиональный тариф Авито (Базовый / Расширенный / Максимальный) для API.',
    },
    {
      id: 'partner_application',
      required: true,
      summary: 'Заявка приложения на developers.avito.ru/applications. По документации Авито сейчас регистрируют только доверенные приложения партнёров.',
    },
    {
      id: 'oauth_authorization_code',
      required: true,
      summary: 'Для работы от лица владельцев нужен authorization_code, не только client_credentials одной учётки. Redirect URI только https.',
    },
    {
      id: 'scopes',
      required: true,
      summary: 'Запросить только нужные скоупы: short_term_rent:read/write, items:info, user:read, при финансах кабинета user_balance:read и user_operations:read, для чатов messenger:read (write — отдельный допуск на реальные сообщения).',
    },
    {
      id: 'owner_consent',
      required: true,
      summary: 'Каждый владелец ASI явно подтверждает доступ своего аккаунта Авито приложению. Ключи не разделяются между аккаунтами.',
    },
    {
      id: 'no_competing_writes',
      required: true,
      summary: 'Пока идёт dual-run со сторонним МК, ASI не получает live write-допуск на тарифы и занятость.',
    },
    {
      id: 'credentials_owner_gate',
      required: true,
      summary: 'Секреты client_id/client_secret и токены — отдельный owner gate. В этом офлайн-контуре секреты не создаются и не читаются.',
    },
  ],
  honestGaps: [
    'Комиссия Авито по броне в STR-контракте есть только как safe_deposit.tax (комиссия с предоплаты). Полного split выплаты за проживание нет — выдумывать нельзя.',
    'Нет GET prices / GET calendar / booking webhook. Изменения броней читаются повторным GET с date_start/date_end.',
    'operations_history подтверждён как метод кабинета, не как реестр выплат за брони STR.',
    'Категория объявления краткосрочной аренды для GET /core/v1/items в этом контракте не зафиксирована.',
    'GET bookings enum: active, canceled, pending. Статус overbook документирован только как эффект POST prices.',
    provenanceJson.credibilityLimitation,
  ],
} as const;

export function isOfficialAvitoMethodId(id: string): id is AvitoOfficialMethodId {
  return AVITO_OFFICIAL_METHODS.some((item) => item.id === id);
}

export function rejectUnofficialAvitoMethod(id: string): never {
  throw Object.assign(
    new Error(`Метод ${id} отсутствует в официальном контракте Авито. Вызов запрещён.`),
    { code: AVITO_METHOD_NOT_IN_CONTRACT_CODE, method: id },
  );
}

export function assertOfficialAvitoBookingStatus(raw: string): AvitoObservedBookingStatus {
  const value = raw.trim().toLowerCase();
  if (value === 'cancelled') return 'canceled';
  if (value === 'overbook') return 'overbook';
  return AVITO_OFFICIAL_BOOKING_STATUSES.includes(value as AvitoOfficialBookingStatus)
    ? (value as AvitoOfficialBookingStatus)
    : 'unknown';
}

export function rublesToMinor(amount: number | null | undefined): number | undefined {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  return Math.round(amount * 100);
}

/** Occupancy and intervals: last day of the span is outside the occupied/open nights. */
export function avitoExclusiveEndDays(dateStart: string, dateEnd: string): string[] {
  const start = Date.parse(`${dateStart}T00:00:00Z`);
  const end = Date.parse(`${dateEnd}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const days: string[] = [];
  for (let ts = start; ts < end; ts += 24 * 60 * 60 * 1000) {
    days.push(new Date(ts).toISOString().slice(0, 10));
  }
  return days;
}

/** Prices: date_to is inclusive. */
export function avitoInclusiveEndDays(dateFrom: string, dateTo: string): string[] {
  const start = Date.parse(`${dateFrom}T00:00:00Z`);
  const end = Date.parse(`${dateTo}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  const days: string[] = [];
  for (let ts = start; ts <= end; ts += 24 * 60 * 60 * 1000) {
    days.push(new Date(ts).toISOString().slice(0, 10));
  }
  return days;
}

export function avitoHalfOpenRangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Half-open spans that only share an endpoint are adjacent, not overlapping. */
export function avitoHalfOpenSpansOverlap(
  spans: Array<{ date_start: string; date_end: string }>,
): boolean {
  for (let i = 0; i < spans.length; i += 1) {
    for (let j = i + 1; j < spans.length; j += 1) {
      if (avitoHalfOpenRangesOverlap(
        spans[i].date_start,
        spans[i].date_end,
        spans[j].date_start,
        spans[j].date_end,
      )) return true;
    }
  }
  return false;
}

export function avitoShiftDate(date: string, days: number): string {
  const start = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(start)) return date;
  return new Date(start + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function avitoYearAheadEnd(dateStart: string): string {
  return avitoShiftDate(dateStart, AVITO_YEAR_AHEAD_NIGHTS);
}

export function avitoYearAheadNights(dateStart: string): string[] {
  return avitoExclusiveEndDays(dateStart, avitoYearAheadEnd(dateStart));
}

export function assertYearAheadCloseConfirmed(
  safety: AvitoYearAheadCloseSafety | null | undefined,
): asserts safety is { confirmYearAheadClose: true } {
  if (safety?.confirmYearAheadClose !== true) {
    throw Object.assign(
      new Error('POST /realty/v1/items/intervals closes unspecified dates for a year ahead. confirmYearAheadClose is required.'),
      { code: AVITO_YEAR_AHEAD_CLOSE_UNCONFIRMED_CODE },
    );
  }
}

export function occupancyNightToOpenEnd(date: string): AvitoOfficialOccupancyItem {
  const start = Date.parse(`${date}T00:00:00Z`);
  const end = new Date(start + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { date_start: date, date_end: end, type: 'manual' };
}
