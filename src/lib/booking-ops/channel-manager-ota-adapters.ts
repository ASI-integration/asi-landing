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
import { createAvitoOfflineLiveCoreAdapter } from './channel-manager-avito-adapter';
import { createSutochnoOfflineLiveCoreAdapter } from './channel-manager-sutochno-adapter';
import type { ChannelManagerProvider } from './channel-manager-access-import';
import { CHANNEL_PROVIDER_ADAPTERS } from './channel-manager-access-import';
import {
  ASI_OTA_CONTRACT_VALIDATION_RULES,
  assertOtaAdapterContractEvidence,
  listOtaContractValidationRules,
} from './channel-manager-ota-contract';
import { Cm02NormalizedExportAdapter, type Cm02ImportInput } from './channel-manager-provider-import';
import { AVITO_STR_SPEC_PROVENANCE } from './channel-manager-avito-schema-validator';
import { SUTOCHNO_CM_SPEC_PROVENANCE } from './channel-manager-sutochno-schema-validator';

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
  | 'offline_contract_ready'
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

export type OfflineQuotaAdapter = ChannelManagerLiveCoreAdapter & {
  readonly connected: false;
  readonly supportsRealApi: false;
  readonly networkCalls: number;
};

export function createOtaQuotaAdapter(id: AsiOtaQuotaCandidateId, input?: Cm02ImportInput): OfflineQuotaAdapter {
  if (input) {
    if (input.config.source !== id) throw Object.assign(new Error('account_scope_mismatch'),{code:'account_scope_mismatch'});
    return new Cm02NormalizedExportAdapter(input);
  }
  if (id === 'avito') {
    return createAvitoOfflineLiveCoreAdapter();
  }
  if (id === 'sutochno') {
    return createSutochnoOfflineLiveCoreAdapter();
  }
  return new UnavailableLiveCoreAdapter(id, 'other');
}

export function createTransitionalChannelManagerAdapter(
  id: TransitionalChannelManagerSource, input?: Cm02ImportInput,
): OfflineQuotaAdapter {
  if (input) {
    if (input.config.source !== id) throw Object.assign(new Error('account_scope_mismatch'),{code:'account_scope_mismatch'});
    return new Cm02NormalizedExportAdapter(input);
  }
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
    status: item.id === 'avito' || item.id === 'sutochno'
      ? 'offline_contract_ready' as const
      : 'candidate_not_connected' as const,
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

export function assertOtaContractValidationStandard(): void {
  const rules = listOtaContractValidationRules();
  for (const rule of Object.keys(ASI_OTA_CONTRACT_VALIDATION_RULES) as Array<keyof typeof ASI_OTA_CONTRACT_VALIDATION_RULES>) {
    if (ASI_OTA_CONTRACT_VALIDATION_RULES[rule] !== true || !rules.includes(rule)) {
      throw new Error(`OTA contract validation rule ${rule} is not locked.`);
    }
  }
  assertOtaAdapterContractEvidence(AVITO_STR_SPEC_PROVENANCE);
  assertOtaAdapterContractEvidence(SUTOCHNO_CM_SPEC_PROVENANCE);
}

/**
 * Transition into first official OTA adapter development.
 * This is not a second channel manager, not a live connection, and not a
 * platform announcement. Owner still selects the 4–6 set and the first legal API.
 */
export const FIRST_OFFICIAL_OTA_ADAPTER_ADMISSION = 'blocked' as const;

export const FIRST_OFFICIAL_OTA_SATISFIED_GATES = [
  'owner_selected_first_candidate_avito',
  'legal_api_contract_documented',
  'offline_adapter_implemented',
] as const;

export const FIRST_OFFICIAL_OTA_REMAINING_GATES = [
  'credentials_owner_gate',
  'read_only_pilot_admission',
  'live_write_admission',
] as const;

export type FirstOfficialOtaAdapterPrep = {
  admission: typeof FIRST_OFFICIAL_OTA_ADAPTER_ADMISSION;
  liveEnabled: false;
  realApi: false;
  networkAllowed: false;
  writePrices: false;
  writeAvailability: false;
  selectedCandidateId: AsiOtaQuotaCandidateId | null;
  officialApiRequired: true;
  scrapingForbidden: true;
  dualRunRequired: true;
  adapter: OfflineQuotaAdapter;
  remainingGates: typeof FIRST_OFFICIAL_OTA_REMAINING_GATES;
  satisfiedGates: typeof FIRST_OFFICIAL_OTA_SATISFIED_GATES;
};

export function prepareFirstOfficialOtaAdapterDevelopment(
  candidateId?: AsiOtaQuotaCandidateId,
): FirstOfficialOtaAdapterPrep {
  return {
    admission: FIRST_OFFICIAL_OTA_ADAPTER_ADMISSION,
    liveEnabled: false,
    realApi: false,
    networkAllowed: false,
    writePrices: false,
    writeAvailability: false,
    selectedCandidateId: candidateId ?? null,
    officialApiRequired: true,
    scrapingForbidden: true,
    dualRunRequired: true,
    adapter: candidateId
      ? createOtaQuotaAdapter(candidateId)
      : new UnavailableLiveCoreAdapter('unselected_official_ota'),
    remainingGates: FIRST_OFFICIAL_OTA_REMAINING_GATES,
    satisfiedGates: FIRST_OFFICIAL_OTA_SATISFIED_GATES,
  };
}

export {
  CHANNEL_MANAGER_WRITES_DISABLED_CODE,
  MANUAL_LIVE_CAPABILITIES,
};
export {
  ASI_OTA_CONTRACT_VALIDATION_RULES,
  assertOtaAdapterContractEvidence,
  listOtaContractValidationRules,
} from './channel-manager-ota-contract';
