/**
 * Official Avito short-term-rent contract used by the offline Live Core adapter.
 *
 * Sources (read-only, 2026-12-04):
 * - https://developers.avito.ru/api-catalog/str/documentation
 * - OpenAPI spec `Краткосрочнаяаренда.json` in the Avito API catalog
 * - Auth / items / account specs in the same catalog
 *
 * This module records confirmed methods and honest gaps. It does not invent
 * endpoints, booking-webhook streams, GET prices, GET calendar, STR commission
 * splits, or a short-term-rent category id.
 */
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
    purpose: 'Read bookings for a listing in a date window. Query: date_start, date_end, with_unpaid.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'put_bookings_info',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/core/v1/accounts/{user_id}/items/{item_id}/bookings',
    purpose: 'Fill occupancy calendar. Official body.bookings items use { date }.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_realty_prices',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/realty/v1/accounts/{user_id}/items/{item_id}/prices',
    purpose: 'Update night price / extra guest fee / min stay for date periods. No official GET prices.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_realty_intervals',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/realty/v1/items/intervals',
    purpose: 'Write availability intervals (with or without quotas). No official GET intervals.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'post_realty_base',
    spec: 'Краткосрочнаяаренда.json',
    http: 'POST',
    path: '/realty/v1/items/{item_id}/base',
    purpose: 'Set base listing params. Confirmed field: min_stay_days.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'get_account_self',
    spec: 'Информацияопользователе.json',
    http: 'GET',
    path: '/core/v1/accounts/self',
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

/** Official STR booking statuses from Avito OpenAPI-derived enum. */
export const AVITO_OFFICIAL_BOOKING_STATUSES = ['active', 'canceled', 'pending'] as const;
export type AvitoOfficialBookingStatus = (typeof AVITO_OFFICIAL_BOOKING_STATUSES)[number];

export type AvitoOfficialContact = {
  email?: string | null;
  name?: string | null;
  phone?: string | null;
};

export type AvitoOfficialSafeDeposit = {
  owner_amount?: number | null;
  tax?: number | null;
  total_amount?: number | null;
};

/** GET /realty/.../bookings item. Official sample on developers.avito.ru/api-catalog/str. */
export type AvitoOfficialBooking = {
  avito_booking_id: number;
  base_price?: number | null;
  check_in: string;
  check_out: string;
  contact?: AvitoOfficialContact | null;
  guest_count?: number | null;
  nights?: number | null;
  safe_deposit?: AvitoOfficialSafeDeposit | null;
  status: AvitoOfficialBookingStatus | string;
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

export type AvitoOfficialPricePeriod = {
  date_from: string;
  date_to?: string;
  price?: number;
  extra_guest_fee?: number;
  minimal_duration?: number;
};

export type AvitoOfficialInterval = {
  date_from: string;
  date_to: string;
};

export const AVITO_METHOD_NOT_IN_CONTRACT_CODE = 'method_not_in_official_contract';
export const AVITO_ACCOUNT_SCOPE_MISMATCH_CODE = 'account_scope_mismatch';
export const AVITO_RATE_LIMIT_CODE = 'avito_rate_limited';
export const AVITO_DISCONNECTED_CODE = 'avito_disconnected';
export const AVITO_RETRYABLE_UPSTREAM_CODE = 'avito_retryable_upstream';

export const ASI_AVITO_PARTNER_ACCESS_REQUIREMENTS = {
  purpose: 'Official partner access for ASI Global as a multi-account short-term-rent channel manager.',
  liveEnabled: false,
  scrapingForbidden: true,
  personalKeysAreNotAChannelManager: true,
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
    'В официальном STR-контракте нет метода комиссии/выплаты брони. base_price и safe_deposit есть; split payout выдумывать нельзя.',
    'Нет GET prices / GET calendar / booking webhook. Изменения броней читаются повторным GET с date_start/date_end.',
    'operations_history подтверждён как метод кабинета, не как реестр выплат за брони STR.',
    'Категория объявления краткосрочной аренды для GET /core/v1/items в этом контракте не зафиксирована.',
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

export function assertOfficialAvitoBookingStatus(raw: string): AvitoOfficialBookingStatus | 'unknown' {
  const value = raw.trim().toLowerCase();
  if (value === 'cancelled') return 'canceled';
  return AVITO_OFFICIAL_BOOKING_STATUSES.includes(value as AvitoOfficialBookingStatus)
    ? (value as AvitoOfficialBookingStatus)
    : 'unknown';
}

export function rublesToMinor(amount: number | null | undefined): number | undefined {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return undefined;
  return Math.round(amount * 100);
}
