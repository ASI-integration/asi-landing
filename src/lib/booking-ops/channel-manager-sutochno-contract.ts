/**
 * Official public Sutochno.ru Channel Manager / iCal contract used by the
 * offline Live Core adapter.
 *
 * Pinned encoding: src/lib/booking-ops/sutochno-cm-spec/official-public-contract.json
 * Provenance: src/lib/booking-ops/sutochno-cm-spec/provenance.json
 *
 * This module records confirmed public capabilities and honest gaps. It does
 * not invent a REST Channel Manager API, host-cabinet scraping methods,
 * Travelpayouts affiliate search, payout fields, or hourly occupancy.
 */
import provenanceJson from './sutochno-cm-spec/provenance.json';

export const SUTOCHNO_OFFICIAL_DOCS = {
  channelManager: 'https://sutochno.ru/help/arendodateli/bronirovanie/channel-manager',
  icalSync: 'https://sutochno.ru/help/arendodateli/bronirovanie/synchro',
  calendar: 'https://sutochno.ru/help/arendodateli/bronirovanie/calendar',
  partnersEmail: 'info@sutochno.ru',
} as const;

export const SUTOCHNO_OFFICIAL_CHANNEL_MANAGERS = [
  'RealtyCalendar.ru',
  'Shelter Cloud (FrontDesk24.ru)',
  'Бронируй Онлайн',
  'LitePMS.ru',
  'Агаст (OtelMS.com)',
  'Контур.Отель',
  'Bnovo.ru',
  'CLOFFHotel.ru',
  'TravelLine.ru',
  'BookingLite.ru',
  'Otelix.pro',
  'Wubook',
] as const;

export type SutochnoOfficialMethodId =
  | 'get_ical_export'
  | 'publish_ical_import_feed'
  | 'bind_sync_key';

export type SutochnoOfficialMethod = {
  id: SutochnoOfficialMethodId;
  spec: 'official-public-contract.json';
  http: 'GET' | 'PUT' | 'OWNER_BINDING';
  path: string;
  operationId: string;
  purpose: string;
  schemaCompleteness: 'confirmed' | 'method_confirmed_payload_incomplete';
  usedByOfflineAdapter: boolean;
  realCallAllowed: false;
};

export const SUTOCHNO_OFFICIAL_METHODS: SutochnoOfficialMethod[] = [
  {
    id: 'get_ical_export',
    spec: 'official-public-contract.json',
    http: 'GET',
    path: '/ical/export',
    operationId: 'getExportCalendar',
    purpose: 'Read occupied dates from the unique Sutochno.ru iCal export URL. DATE values only; DTEND exclusive.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'publish_ical_import_feed',
    spec: 'official-public-contract.json',
    http: 'PUT',
    path: '/ical/import-feed',
    operationId: 'publishImportCalendar',
    purpose: 'Host an iCal feed of occupied dates for the host to paste into Sutochno.ru import. Not a REST write to api.sutochno.ru.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
  {
    id: 'bind_sync_key',
    spec: 'official-public-contract.json',
    http: 'OWNER_BINDING',
    path: '/owner/sync-key',
    operationId: 'bindSyncKey',
    purpose: 'Owner copies the Channel Manager sync key from a published Sutochno listing and maps it to an ASI property. No object-catalog HTTP API is published.',
    schemaCompleteness: 'confirmed',
    usedByOfflineAdapter: true,
    realCallAllowed: false,
  },
];

export const SUTOCHNO_METHODS_NOT_IN_PUBLIC_CONTRACT = [
  'rest_list_objects',
  'rest_get_bookings',
  'rest_write_prices',
  'rest_write_availability',
  'rest_write_min_stay',
  'rest_write_room_count',
  'rest_finance_payouts',
  'host_cabinet_scraping',
  'travelpayouts_affiliate_search',
  'hourly_occupancy',
] as const;

export type SutochnoObjectKind = 'apartment' | 'hotel_category';

export type SutochnoIcalStatus = 'CONFIRMED' | 'CANCELLED' | 'TENTATIVE';

export type SutochnoIcalVEvent = {
  uid: string;
  dtstart: string;
  dtend: string;
  status?: SutochnoIcalStatus;
  summary?: string;
};

export type SutochnoIcalOccupancyDocument = {
  prodid: string;
  calscale?: 'GREGORIAN';
  events: SutochnoIcalVEvent[];
};

export type SutochnoSyncKeyBinding = {
  objectId: string;
  propertyId: string;
  hotelId?: string | null;
  objectKind: SutochnoObjectKind;
  syncKey: string;
  publishedOnSutochno?: boolean;
};

export type SutochnoListing = {
  objectId: string;
  title?: string;
  objectKind: SutochnoObjectKind;
  hotelId?: string | null;
  publishedOnSutochno: boolean;
};

export type SutochnoMassAvailabilitySafety = {
  confirmMassClose?: boolean;
  confirmMassOpen?: boolean;
};

export const SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE = 'method_not_in_official_contract';
export const SUTOCHNO_ACCOUNT_SCOPE_MISMATCH_CODE = 'account_scope_mismatch';
export const SUTOCHNO_RATE_LIMIT_CODE = 'sutochno_rate_limited';
export const SUTOCHNO_DISCONNECTED_CODE = 'sutochno_disconnected';
export const SUTOCHNO_RETRYABLE_UPSTREAM_CODE = 'sutochno_retryable_upstream';
export const SUTOCHNO_OCCUPANCY_OVERLAP_CODE = 'sutochno_occupancy_overlap';
export const SUTOCHNO_SCHEMA_INVALID_CODE = 'sutochno_schema_invalid';
export const SUTOCHNO_MASS_CLOSE_UNCONFIRMED_CODE = 'sutochno_mass_close_unconfirmed';
export const SUTOCHNO_MASS_OPEN_UNCONFIRMED_CODE = 'sutochno_mass_open_unconfirmed';
export const SUTOCHNO_ONE_TARIFF_CODE = 'sutochno_one_tariff_only';
export const SUTOCHNO_ONE_CM_CODE = 'sutochno_one_channel_manager_only';
export const SUTOCHNO_UNPUBLISHED_OBJECT_CODE = 'sutochno_object_not_published';
export const SUTOCHNO_FINANCE_NOT_IN_CONTRACT_CODE = 'sutochno_finance_not_in_public_contract';
export const SUTOCHNO_HOURLY_DISABLED_CODE = 'sutochno_hourly_disabled';
export const SUTOCHNO_MASS_CLOSE_NIGHTS = 60;
export const SUTOCHNO_OFFLINE_CLOCK_DATE = '2026-12-01';
export const SUTOCHNO_ICAL_REFRESH_HOURS = 2;

export const ASI_SUTOCHNO_PARTNER_ACCESS_REQUIREMENTS = {
  purpose: 'Official partner access for ASI Global as a multi-account Channel Manager on Sutochno.ru.',
  liveEnabled: false,
  scrapingForbidden: true,
  personalKeysAreNotAChannelManager: true,
  asiOnOfficialWhitelist: false,
  specProvenance: provenanceJson,
  steps: [
    {
      id: 'legal_entity',
      required: true,
      summary: 'Юрлицо или ИП ASI Integration / ASI Global и договоры с владельцами объектов.',
    },
    {
      id: 'sutochno_host_accounts',
      required: true,
      summary: 'Каждый владелец публикует объекты в экстранете Суточно.ру до настройки синхронизации.',
    },
    {
      id: 'partner_whitelist',
      required: true,
      summary: 'Официальный список Channel Manager закрытый. ASI в нём нет. Нужно обращение в отдел партнёров info@sutochno.ru / 8 (800) 555 26 08, чтобы добавить ASI Channel Manager.',
    },
    {
      id: 'sync_key_per_object',
      required: true,
      summary: 'После появления ASI в списке: Мои объекты → шестерёнка → Синхронизация календаря → Channel Manager → скопировать ключ. Квартира — ключ на объявление; отель — один ключ на все категории.',
    },
    {
      id: 'one_cm_one_tariff',
      required: true,
      summary: 'К одному объекту или категории можно подключить только один Channel Manager. Суточно.ру принимает только один тариф.',
    },
    {
      id: 'ical_occupancy_fallback',
      required: false,
      summary: 'Без партнёрского CM остаётся публичный iCal занятости (импорт/экспорт уникальных ссылок, задержка до 2 часов). Цены, мин. срок, число номеров, гость и выплаты в iCal не входят.',
    },
    {
      id: 'credentials_owner_gate',
      required: true,
      summary: 'Ключи синхронизации и любые будущие секреты — отдельный owner gate. В этом контуре секреты не создаются и не читаются.',
    },
    {
      id: 'dual_run',
      required: true,
      summary: 'Dual-run со сторонним МК без конкурирующих live-записей, пока нет live_write_admission.',
    },
  ],
} as const;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function sutochnoExclusiveEndDays(dateStart: string, dateEnd: string): string[] {
  const start = Date.parse(`${dateStart}T00:00:00Z`);
  const end = Date.parse(`${dateEnd}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const days: string[] = [];
  for (let ts = start; ts < end; ts += 24 * 60 * 60 * 1000) {
    days.push(new Date(ts).toISOString().slice(0, 10));
  }
  return days;
}

export function sutochnoHalfOpenRangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function sutochnoOccupiedNights(events: SutochnoIcalVEvent[]): string[] {
  const nights = new Set<string>();
  for (const event of events) {
    if (event.status === 'CANCELLED') continue;
    for (const date of sutochnoExclusiveEndDays(event.dtstart, event.dtend)) nights.add(date);
  }
  return [...nights].sort();
}

export function assertValidIsoDate(value: string): void {
  const match = DATE_RE.exec(value);
  if (!match) {
    throw Object.assign(new Error(`Sutochno date must be YYYY-MM-DD: ${value}`), {
      code: SUTOCHNO_SCHEMA_INVALID_CODE,
    });
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const roundTrip = new Date(utc);
  if (
    roundTrip.getUTCFullYear() !== year
    || roundTrip.getUTCMonth() + 1 !== month
    || roundTrip.getUTCDate() !== day
  ) {
    throw Object.assign(new Error(`Sutochno date is not a real calendar day: ${value}`), {
      code: SUTOCHNO_SCHEMA_INVALID_CODE,
    });
  }
}

export function rejectUnofficialSutochnoMethod(id: string): never {
  throw Object.assign(
    new Error(`Метод ${id} отсутствует в публичном контракте Суточно.ру.`),
    { code: SUTOCHNO_METHOD_NOT_IN_CONTRACT_CODE },
  );
}

export function assertMassAvailabilityConfirmed(
  document: SutochnoIcalOccupancyDocument,
  safety?: SutochnoMassAvailabilitySafety | null,
): void {
  const nights = sutochnoOccupiedNights(document.events);
  const hasActiveEvents = document.events.some((event) => event.status !== 'CANCELLED');
  if (!hasActiveEvents && safety?.confirmMassOpen !== true) {
    throw Object.assign(
      new Error('Пустой iCal открывает все даты. Нужно confirmMassOpen.'),
      { code: SUTOCHNO_MASS_OPEN_UNCONFIRMED_CODE },
    );
  }
  if (nights.length >= SUTOCHNO_MASS_CLOSE_NIGHTS && safety?.confirmMassClose !== true) {
    throw Object.assign(
      new Error(`iCal закрывает ${nights.length} ночей. Нужно confirmMassClose.`),
      { code: SUTOCHNO_MASS_CLOSE_UNCONFIRMED_CODE },
    );
  }
}
