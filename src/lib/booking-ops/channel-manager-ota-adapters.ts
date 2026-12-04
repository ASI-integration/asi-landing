/**
 * Unified Live Core adapter contract for 4–6 OTA quota candidates and
 * transitional third-party channel managers.
 *
 * This is not a second channel manager: every adapter implements
 * `ChannelManagerLiveCoreAdapter`. Real API, network I/O and outbound
 * price/availability writes stay disabled until a separate admission.
 */
import {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  MANUAL_LIVE_CAPABILITIES,
  rejectLiveCoreOutboundWrite,
  type ChannelLiveAdapterIdentity,
  type ChannelLiveCalendarDay,
  type ChannelLiveCapabilities,
  type ChannelLiveExternalBooking,
  type ChannelLiveExternalProperty,
  type ChannelLiveInitialSnapshot,
  type ChannelLiveProviderCursor,
  type ChannelLiveBookingChangeKind,
  type ChannelManagerLiveCoreAdapter,
  type NormalizedExternalBookingStatus,
  classifyBookingChange,
  normalizeExternalBookingStatus,
} from './channel-manager-live-core';
import type { ChannelManagerProvider } from './channel-manager-access-import';
import { CHANNEL_PROVIDER_ADAPTERS } from './channel-manager-access-import';

export const ASI_OTA_QUOTA_MIN = 4;
export const ASI_OTA_QUOTA_MAX = 6;

/** Quota candidates. None is declared connected. Owner still chooses the 4–6 set. */
export const ASI_OTA_QUOTA_CANDIDATES = [
  { id: 'sutochno', label: 'Суточно', slot: 'ota' },
  { id: 'avito', label: 'Авито', slot: 'ota' },
  { id: 'yandex_travel', label: 'Яндекс Путешествия', slot: 'ota' },
  { id: 'ostrovok', label: 'Островок', slot: 'ota' },
  { id: 'ozon_travel', label: 'Ozon Travel', slot: 'ota' },
  { id: 'direct_corporate', label: 'Прямые и корпоративные брони', slot: 'direct' },
] as const;

export type AsiOtaQuotaCandidateId = (typeof ASI_OTA_QUOTA_CANDIDATES)[number]['id'];

/**
 * Transitional calendar sources during paid-CM dual-run. These are not quota
 * slots and must not be advertised as connected OTA.
 */
export const TRANSITIONAL_CHANNEL_MANAGER_SOURCES = ['bnovo', 'realtycalendar', 'travelline'] as const;
export type TransitionalChannelManagerSource = (typeof TRANSITIONAL_CHANNEL_MANAGER_SOURCES)[number];

export const REAL_API_NOT_CONNECTED_CODE = 'real_api_not_connected';
export const CANDIDATE_NOT_CONNECTED_CODE = 'candidate_not_connected';

export type AsiChannelAdapterStatus =
  | 'manual_available'
  | 'foundation'
  | 'candidate_not_connected'
  | 'blocked';

const UNAVAILABLE_CAPABILITIES: ChannelLiveCapabilities = {
  listExternalProperties: false,
  initialBookingSnapshot: false,
  calendarSnapshot: false,
  incrementalCursor: false,
  webhooks: false,
  writePrices: false,
  writeAvailability: false,
};

function cursorPlaceholder(note: string): ChannelLiveProviderCursor[] {
  return [{ stream: 'incremental', checkpoint: null, note }];
}

async function notConnected(id: string, action: string): Promise<never> {
  throw Object.assign(
    new Error(`Адаптер ${id} не подключён (${action}). Реальный API и сеть запрещены в этом контуре.`),
    { code: REAL_API_NOT_CONNECTED_CODE },
  );
}

/**
 * Unavailable Live Core adapter for an OTA quota candidate or a transitional CM.
 * Read methods fail closed. Write methods always throw `writes_disabled`.
 */
export class UnavailableLiveCoreAdapter implements ChannelManagerLiveCoreAdapter {
  readonly provider: ChannelManagerProvider;
  readonly capabilities = UNAVAILABLE_CAPABILITIES;
  readonly candidateId: string;
  readonly connected = false as const;
  readonly supportsRealApi = false as const;
  readonly networkCalls = 0;

  constructor(candidateId: string, provider: ChannelManagerProvider = 'other') {
    this.candidateId = candidateId;
    this.provider = provider;
  }

  getIdentity(): ChannelLiveAdapterIdentity {
    return {
      provider: this.provider,
      label: `${this.candidateId} (не подключён)`,
      supportsRealApi: false,
    };
  }

  normalizeBookingStatus(raw: unknown): NormalizedExternalBookingStatus {
    return normalizeExternalBookingStatus(raw);
  }

  classifyBookingChange(
    previousStatus: string | null | undefined,
    next: NormalizedExternalBookingStatus,
  ): ChannelLiveBookingChangeKind {
    return classifyBookingChange(previousStatus, next);
  }

  getProviderCursorPlaceholder(): ChannelLiveProviderCursor[] {
    return cursorPlaceholder('Candidate adapter has no provider cursor.');
  }

  listExternalProperties(): Promise<ChannelLiveExternalProperty[]> {
    return notConnected(this.candidateId, 'listExternalProperties');
  }

  fetchInitialBookingSnapshot(): Promise<ChannelLiveExternalBooking[]> {
    return notConnected(this.candidateId, 'fetchInitialBookingSnapshot');
  }

  fetchCalendarSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return notConnected(this.candidateId, 'fetchCalendarSnapshot');
  }

  fetchPricingSnapshot(): Promise<ChannelLiveCalendarDay[]> {
    return notConnected(this.candidateId, 'fetchPricingSnapshot');
  }

  loadInitialSnapshot(): Promise<ChannelLiveInitialSnapshot> {
    return notConnected(this.candidateId, 'loadInitialSnapshot');
  }

  readBookings(): Promise<ChannelLiveExternalBooking[]> {
    return notConnected(this.candidateId, 'readBookings');
  }

  readCalendar(): Promise<ChannelLiveCalendarDay[]> {
    return notConnected(this.candidateId, 'readCalendar');
  }

  readRates(): Promise<ChannelLiveCalendarDay[]> {
    return notConnected(this.candidateId, 'readRates');
  }

  async writePrices(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('prices');
  }

  async writeAvailability(input?: unknown): Promise<never> {
    void input;
    return rejectLiveCoreOutboundWrite('availability');
  }
}

export function createOtaQuotaAdapter(id: AsiOtaQuotaCandidateId): UnavailableLiveCoreAdapter {
  return new UnavailableLiveCoreAdapter(id, 'other');
}

export function createTransitionalChannelManagerAdapter(
  id: TransitionalChannelManagerSource,
): UnavailableLiveCoreAdapter {
  return new UnavailableLiveCoreAdapter(id, id);
}

export function listUnifiedLiveCoreAdapterCatalog(): Array<{
  id: string;
  role: 'quota_candidate' | 'transitional_cm' | 'manual';
  connected: false;
  supportsRealApi: false;
  writePrices: false;
  writeAvailability: false;
  status: AsiChannelAdapterStatus;
}> {
  const quota = ASI_OTA_QUOTA_CANDIDATES.map((item) => ({
    id: item.id,
    role: 'quota_candidate' as const,
    connected: false as const,
    supportsRealApi: false as const,
    writePrices: false as const,
    writeAvailability: false as const,
    status: 'candidate_not_connected' as const,
  }));
  const transitional = TRANSITIONAL_CHANNEL_MANAGER_SOURCES.map((id) => ({
    id,
    role: 'transitional_cm' as const,
    connected: false as const,
    supportsRealApi: false as const,
    writePrices: false as const,
    writeAvailability: false as const,
    status: 'foundation' as const,
  }));
  return [
    {
      id: 'manual',
      role: 'manual',
      connected: false,
      supportsRealApi: false,
      writePrices: false,
      writeAvailability: false,
      status: 'manual_available',
    },
    ...transitional,
    ...quota,
  ];
}

export function assertOtaQuotaNotDeclaredConnected(): void {
  if (ASI_OTA_QUOTA_CANDIDATES.length < ASI_OTA_QUOTA_MIN || ASI_OTA_QUOTA_CANDIDATES.length > ASI_OTA_QUOTA_MAX) {
    throw new Error('Квота кандидатов OTA должна быть 4–6 позиций, без объявления подключений.');
  }
  for (const item of ASI_OTA_QUOTA_CANDIDATES) {
    const adapter = createOtaQuotaAdapter(item.id);
    if (adapter.connected || adapter.supportsRealApi || adapter.networkCalls !== 0) {
      throw new Error(`Кандидат ${item.id} нельзя объявлять подключённым.`);
    }
  }
}

export function assertPlaceholderProvidersHaveNoRealApi(): void {
  for (const provider of TRANSITIONAL_CHANNEL_MANAGER_SOURCES) {
    if (CHANNEL_PROVIDER_ADAPTERS[provider]?.supports_real_api !== false) {
      throw new Error(`Провайдер ${provider} не должен иметь supports_real_api.`);
    }
  }
}

export { CHANNEL_MANAGER_WRITES_DISABLED_CODE, MANUAL_LIVE_CAPABILITIES };
