import { currentImportTransaction } from './channel-import-transaction-access';
import { runSutochnoImportTransaction } from './channel-import-transaction-runtime';
import { createHash, randomUUID } from 'node:crypto';
import { supabase } from '@/lib/supabase';
import { currentChannelImportWriteFence, withChannelImportWriteFence } from './channel-manager-write-fence';
import { auditChannelImportAvailability } from './availability-overbooking-protection';
import {
  attachAutoSendDecisionMetadata,
  canAutoSendCommunicationIntent,
} from './communication-auto-send-policy';
import { processInboundBookingRequest } from './real-booking-intake-autopilot';
import {
  assertChannelManagerConnectionScopeCurrent,
  resolveChannelManagerConnectionScope,
  type ChannelManagerCanonicalScope,
} from './channel-manager-scope';

export const CHANNEL_MANAGER_PROVIDERS = ['manual', 'bnovo', 'realtycalendar', 'travelline', 'other'] as const;
export type ChannelManagerProvider = (typeof CHANNEL_MANAGER_PROVIDERS)[number];
export const CHANNEL_MANAGER_ONBOARDING_STATUSES = [
  'not_started', 'provider_selected', 'account_required', 'access_requested', 'access_received',
  'operator_review', 'import_ready', 'manual_snapshot_available', 'pilot_activation_pending',
  'connected_placeholder', 'blocked',
] as const;
export type ChannelManagerOnboardingStatus = (typeof CHANNEL_MANAGER_ONBOARDING_STATUSES)[number];
export const CHANNEL_MANAGER_ONBOARDING_STATUS_LABELS: Record<ChannelManagerOnboardingStatus, string> = {
  not_started: 'Не начато',
  provider_selected: 'Провайдер выбран',
  account_required: 'Нужен аккаунт провайдера',
  access_requested: 'Доступ запрошен',
  access_received: 'Доступ получен безопасно',
  operator_review: 'Проверка оператором',
  import_ready: 'Готово к импорту',
  manual_snapshot_available: 'Доступен импорт snapshot',
  pilot_activation_pending: 'Ожидает пилотной активации',
  connected_placeholder: 'Подготовка завершена — API ещё не активен',
  blocked: 'Подключение заблокировано',
};
export const CHANNEL_IMPORT_TYPES = ['full', 'objects', 'bookings', 'calendar', 'pricing', 'availability', 'manual_snapshot', 'initial_sync', 'incremental_sync', 'reconciliation_recovery'] as const;
export type ChannelImportType = (typeof CHANNEL_IMPORT_TYPES)[number];

export type ChannelManagerConnection = {
  id: string;
  ownerSetupId: string | null;
  propertySetupId: string | null;
  ownerId: string | null;
  provider: ChannelManagerProvider;
  sourceId: string;
  status: string;
  accessStatus: string;
  safeAccessRef: string | null;
  providerAccountRef: string | null;
  lastImportAt: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  failureReason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ChannelImportRun = {
  id: string;
  connectionId: string;
  provider: ChannelManagerProvider;
  status: string;
  importType: ChannelImportType;
  startedAt: string | null;
  finishedAt: string | null;
  importedObjectsCount: number;
  importedBookingsCount: number;
  importedCalendarDaysCount: number;
  importedPricesCount: number;
  warnings: unknown[];
  errors: unknown[];
  safeSummary: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ManualChannelSnapshot = {
  objects?: Array<Record<string, unknown>>;
  bookings?: Array<Record<string, unknown>>;
  calendar?: Array<Record<string, unknown>>;
  pricing?: Array<Record<string, unknown>>;
};

export type ChannelProviderAdapter = {
  provider_key: ChannelManagerProvider;
  supports_objects_import: boolean;
  supports_bookings_import: boolean;
  supports_calendar_import: boolean;
  supports_pricing_import: boolean;
  supports_real_api: boolean;
  importObjects: (connectionId: string, rows: Array<Record<string, unknown>>, options?: { importRunId?: string }) => Promise<number>;
  importBookings: (connectionId: string, rows: Array<Record<string, unknown>>, options?: { importRunId?: string }) => Promise<number>;
  importCalendar: (connectionId: string, rows: Array<Record<string, unknown>>, options?: { importRunId?: string }) => Promise<number>;
  importPricing: (connectionId: string, rows: Array<Record<string, unknown>>, options?: { importRunId?: string }) => Promise<number>;
};

const SECRET_KEY_RE = /(?:password|passwd|парол|token|токен|api[_-]?key|secret|client[_-]?secret|authorization|cookie|login|логин)/iu;
const SECRET_VALUE_RE = /(?:bearer\s+[a-z0-9._~+/=-]{8,}|(?:password|пароль|token|api[_-]?key|secret)\s*[:=]\s*\S+)/iu;
const SAFE_REF_RE = /^(?:vault|secret|credential|operator|manual|ref|cm):[a-z0-9_./:@-]+$/iu;
const MAX_SNAPSHOT_BYTES = 1_000_000;
const MAX_SNAPSHOT_ROWS = 500;

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function nullableText(value: unknown): string | null {
  return text(value) || null;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeDate(value: unknown): string | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.valueOf()) ? null : parsed.toISOString().slice(0, 10);
}

function normalizeProvider(value: unknown): ChannelManagerProvider {
  const provider = text(value).toLowerCase();
  if ((CHANNEL_MANAGER_PROVIDERS as readonly string[]).includes(provider)) return provider as ChannelManagerProvider;
  return 'other';
}

export function parseChannelManagerProvider(value: unknown): ChannelManagerProvider {
  const provider = text(value).toLowerCase();
  if (!(CHANNEL_MANAGER_PROVIDERS as readonly string[]).includes(provider)) {
    throw new Error('Выберите поддерживаемого провайдера.');
  }
  return provider as ChannelManagerProvider;
}

function assertUuid(value: unknown, label = 'ID'): string {
  const id = text(value);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)) {
    throw new Error(`${label} указан неверно.`);
  }
  return id;
}

export function findSecretPath(value: unknown, path = 'payload'): string | null {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = findSecretPath(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) return `${path}.${key}`;
      const found = findSecretPath(child, `${path}.${key}`);
      if (found) return found;
    }
    return null;
  }
  return typeof value === 'string' && SECRET_VALUE_RE.test(value) ? path : null;
}

function assertNoSecrets(value: unknown): void {
  if (findSecretPath(value)) throw new Error('Пароли, токены и другие секреты нельзя передавать или сохранять в импорте.');
}

function validateSafeAccessRef(value: unknown): string | null {
  const ref = nullableText(value);
  if (!ref) return null;
  if (ref.length > 255 || SECRET_VALUE_RE.test(ref) || !SAFE_REF_RE.test(ref)) {
    throw new Error('Укажите только безопасную ссылку на доступ, например vault:cm/object-1 или operator:confirmed.');
  }
  return ref;
}

function safeMetadata(metadata?: Record<string, unknown>): Record<string, unknown> {
  const result = metadata ?? {};
  assertNoSecrets(result);
  return result;
}

function mapConnection(row: Record<string, unknown>): ChannelManagerConnection {
  return {
    id: text(row.id), ownerSetupId: nullableText(row.owner_setup_id), propertySetupId: nullableText(row.property_setup_id),
    ownerId: nullableText(row.owner_id), provider: normalizeProvider(row.provider), sourceId: text(row.source_id) || 'legacy', status: text(row.status),
    accessStatus: text(row.access_status), safeAccessRef: nullableText(row.safe_access_ref),
    providerAccountRef: nullableText(row.provider_account_ref), lastImportAt: nullableText(row.last_import_at),
    lastSuccessAt: nullableText(row.last_success_at), lastFailureAt: nullableText(row.last_failure_at),
    failureReason: nullableText(row.failure_reason), metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: text(row.created_at), updatedAt: text(row.updated_at),
  };
}

function mapRun(row: Record<string, unknown>): ChannelImportRun {
  return {
    id: text(row.id), connectionId: text(row.connection_id), provider: normalizeProvider(row.provider),
    status: text(row.status), importType: text(row.import_type) as ChannelImportType,
    startedAt: nullableText(row.started_at), finishedAt: nullableText(row.finished_at),
    importedObjectsCount: Number(row.imported_objects_count ?? 0), importedBookingsCount: Number(row.imported_bookings_count ?? 0),
    importedCalendarDaysCount: Number(row.imported_calendar_days_count ?? 0), importedPricesCount: Number(row.imported_prices_count ?? 0),
    warnings: Array.isArray(row.warnings) ? row.warnings : [], errors: Array.isArray(row.errors) ? row.errors : [],
    safeSummary: nullableText(row.safe_summary), metadata: (row.metadata as Record<string, unknown>) ?? {},
    createdAt: text(row.created_at), updatedAt: text(row.updated_at),
  };
}

const IMPORT_RUN_SCOPE_KEY = 'canonicalConnectionScope';

function serializeChannelManagerScope(scope: ChannelManagerCanonicalScope): Record<string, string | null> {
  return {
    connectionId: scope.connectionId,
    ownerSetupId: scope.ownerSetupId,
    propertySetupId: scope.propertySetupId,
    propertyId: scope.propertyId,
    accountId: scope.accountId,
  };
}

function parseImportRunScope(run: ChannelImportRun): ChannelManagerCanonicalScope {
  const raw = run.metadata?.[IMPORT_RUN_SCOPE_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('У запуска импорта отсутствует канонический контур подключения.'), {
      code: 'connection_scope_invalid',
    });
  }
  const scope = raw as Record<string, unknown>;
  const connectionId = text(scope.connectionId);
  const ownerSetupId = text(scope.ownerSetupId);
  const propertySetupId = text(scope.propertySetupId);
  if (!connectionId || !ownerSetupId || !propertySetupId || connectionId !== run.connectionId) {
    throw Object.assign(new Error('Канонический контур запуска импорта повреждён.'), {
      code: 'connection_scope_invalid',
    });
  }
  return {
    connectionId,
    ownerSetupId,
    propertySetupId,
    propertyId: nullableText(scope.propertyId),
    accountId: nullableText(scope.accountId),
  };
}

async function getConnection(connectionId: string): Promise<ChannelManagerConnection> {
  const id = assertUuid(connectionId, 'ID подключения');
  const { data, error } = await supabase.from('booking_channel_manager_connections').select('*').eq('id', id).maybeSingle();
  if (error || !data) throw new Error(error?.message ?? 'Подключение не найдено.');
  return mapConnection(data as Record<string, unknown>);
}

function connectionScopeMismatch(message: string): Error {
  return Object.assign(new Error(message), { code: 'account_scope_mismatch' });
}

async function assertPropertySetupInitializationScopeCurrent(
  propertySetupId: string,
  expectedOwnerSetupId: string,
  expectedPropertyId: string | null,
): Promise<void> {
  const { data: property, error } = await supabase
    .from('booking_property_setup_profiles')
    .select('id,owner_setup_id,property_id')
    .eq('id', propertySetupId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!property) throw connectionScopeMismatch('Профиль объекта исчез до создания подключения.');
  if (
    text(property.owner_setup_id) !== expectedOwnerSetupId
    || nullableText(property.property_id) !== expectedPropertyId
  ) {
    throw connectionScopeMismatch('Контур объекта изменился до создания подключения.');
  }
}

async function assertInitializedConnectionScopeCurrent(
  connection: ChannelManagerConnection,
  expectedOwnerSetupId: string,
  expectedPropertySetupId: string,
  expectedPropertyId: string | null,
): Promise<void> {
  const current = await resolveChannelManagerConnectionScope(connection);
  if (
    current.ownerSetupId !== expectedOwnerSetupId
    || current.propertySetupId !== expectedPropertySetupId
    || current.propertyId !== expectedPropertyId
  ) {
    throw connectionScopeMismatch('Контур объекта изменился во время создания подключения.');
  }
}

function assertConnectionMetadataKeepsScope(
  metadata: Record<string, unknown>,
  expectedScope: ChannelManagerCanonicalScope,
): void {
  if (nullableText(metadata.accountId) !== expectedScope.accountId) {
    throw connectionScopeMismatch('Аккаунт подключения изменился во время операции.');
  }
}

async function updateChannelManagerConnectionWithinScope(
  connectionId: string,
  expectedScope: ChannelManagerCanonicalScope,
  buildPatch: (current: ChannelManagerConnection) => Record<string, unknown>,
  errorMessage: string,
): Promise<ChannelManagerConnection> {
  if (connectionId !== expectedScope.connectionId) {
    throw connectionScopeMismatch('Операция относится к другому подключению.');
  }
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const current = await getConnection(connectionId);
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const patch = buildPatch(current);
  if (patch.metadata && typeof patch.metadata === 'object' && !Array.isArray(patch.metadata)) {
    assertConnectionMetadataKeepsScope(patch.metadata as Record<string, unknown>, expectedScope);
  }
  const { data, error } = await supabase
    .from('booking_channel_manager_connections')
    .update(patch)
    .eq('id', connectionId)
    .eq('owner_setup_id', expectedScope.ownerSetupId)
    .eq('property_setup_id', expectedScope.propertySetupId)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw connectionScopeMismatch(errorMessage);
  const updated = mapConnection(data as Record<string, unknown>);
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  return updated;
}

async function updateChannelManagerPropertyAccessWithinScope(
  expectedScope: ChannelManagerCanonicalScope,
  channelAccessStatus: string,
  updatedAt: string,
): Promise<void> {
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const { data, error } = await supabase
    .from('booking_property_setup_profiles')
    .update({ channel_access_status: channelAccessStatus, updated_at: updatedAt })
    .eq('id', expectedScope.propertySetupId)
    .eq('owner_setup_id', expectedScope.ownerSetupId)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw connectionScopeMismatch('Профиль объекта изменился во время обновления доступа.');
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
}

export async function queueChannelManagerCommunication(
  connection: ChannelManagerConnection,
  messageType: string,
  messageText: string,
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<string | null> {
  if (!connection.ownerSetupId) return null;
  const decision = await canAutoSendCommunicationIntent({
    actorType: 'owner', purpose: 'internal_status_notice', channel: 'manual', messageText,
    metadata: { messageType, channelManagerAccessImport: true },
  }, { ownerId: connection.ownerId, propertyId: null });
  if (expectedScope) await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const id = randomUUID();
  const now = new Date().toISOString();
  const { error } = await supabase.from('booking_owner_setup_communication_intents').insert({
    id, owner_setup_id: connection.ownerSetupId, property_setup_id: connection.propertySetupId,
    message_type: messageType, channel: 'manual', status: 'draft_ready', message_text: messageText,
    message_template_key: messageType,
    metadata: attachAutoSendDecisionMetadata({ channelManagerAccessImport: true, connectionId: connection.id }, decision),
    created_at: now, updated_at: now,
  });
  if (error) throw new Error(error.message);
  return id;
}

function unavailableAdapter(provider: ChannelManagerProvider): ChannelProviderAdapter {
  const fail = async (): Promise<never> => {
    throw new Error(`Реальный API ${provider} в этой версии не подключён. Используйте ручной снимок JSON.`);
  };
  return {
    provider_key: provider,
    supports_objects_import: false, supports_bookings_import: false, supports_calendar_import: false,
    supports_pricing_import: false, supports_real_api: false,
    importObjects: fail, importBookings: fail, importCalendar: fail, importPricing: fail,
  };
}

export const CHANNEL_PROVIDER_ADAPTERS: Record<ChannelManagerProvider, ChannelProviderAdapter> = {
  manual: {
    provider_key: 'manual', supports_objects_import: true, supports_bookings_import: true,
    supports_calendar_import: true, supports_pricing_import: true, supports_real_api: false,
    importObjects: importChannelObjects, importBookings: importChannelBookings,
    importCalendar: importChannelCalendar,
    importPricing: (connectionId, rows, options) => importChannelCalendar(connectionId, rows, { ...options, pricing: true }),
  },
  bnovo: unavailableAdapter('bnovo'),
  realtycalendar: unavailableAdapter('realtycalendar'),
  travelline: unavailableAdapter('travelline'),
  other: unavailableAdapter('other'),
};

export async function initializeChannelManagerConnection(propertySetupId: string, provider: ChannelManagerProvider, metadata?: Record<string, unknown>): Promise<ChannelManagerConnection> {
  const propertyId = assertUuid(propertySetupId, 'ID профиля объекта');
  const normalizedProvider = normalizeProvider(provider);
  const tag = metadata?.cm02SourceId;
  const otaSources = ['avito','sutochno','yandex_travel','ostrovok','ozon_travel'];
  if (tag !== undefined && (typeof tag !== 'string'
      || (normalizedProvider === 'other' ? !otaSources.includes(tag) : tag !== normalizedProvider))) {
    throw new Error('channel_source_invalid');
  }
  const sourceId = normalizedProvider === 'other' && typeof tag === 'string' ? tag : 'legacy';
  const { data: property, error: propertyError } = await supabase.from('booking_property_setup_profiles').select('*').eq('id', propertyId).maybeSingle();
  if (propertyError || !property) throw new Error('Профиль объекта не найден.');
  const expectedOwnerSetupId = text(property.owner_setup_id);
  if (!expectedOwnerSetupId) throw connectionScopeMismatch('У профиля объекта не указан владелец.');
  const expectedPropertyId = nullableText(property.property_id);
  await assertPropertySetupInitializationScopeCurrent(propertyId, expectedOwnerSetupId, expectedPropertyId);
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(), owner_setup_id: expectedOwnerSetupId, property_setup_id: propertyId,
    owner_id: null, provider: normalizedProvider, source_id: sourceId, status: 'not_started', access_status: 'unknown',
    metadata: safeMetadata(metadata), created_at: now, updated_at: now,
  };
  const { data, error } = await supabase.from('booking_channel_manager_connections').upsert(row, { onConflict: 'property_setup_id,provider,source_id', ignoreDuplicates: true }).select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (data) {
    const connection = mapConnection(data as Record<string, unknown>);
    await assertInitializedConnectionScopeCurrent(connection, expectedOwnerSetupId, propertyId, expectedPropertyId);
    return connection;
  }
  const { data: existing, error: existingError } = await supabase.from('booking_channel_manager_connections').select('*').eq('property_setup_id', propertyId).eq('provider', normalizedProvider).eq('source_id', sourceId).single();
  if (existingError || !existing) throw new Error(existingError?.message ?? 'Не удалось создать подключение.');
  const connection = mapConnection(existing as Record<string, unknown>);
  await assertInitializedConnectionScopeCurrent(connection, expectedOwnerSetupId, propertyId, expectedPropertyId);
  return connection;
}

export async function requestChannelManagerAccess(
  propertySetupId: string,
  provider: ChannelManagerProvider,
  metadata?: Record<string, unknown>,
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<ChannelManagerConnection> {
  const connection = expectedScope ? await getConnection(expectedScope.connectionId)
    : await initializeChannelManagerConnection(propertySetupId, provider, metadata);
  if (connection.propertySetupId !== propertySetupId || connection.provider !== provider) {
    throw connectionScopeMismatch('Контур запроса доступа не совпадает с подключением.');
  }
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  const now = new Date().toISOString();
  const updated = await updateChannelManagerConnectionWithinScope(
    connection.id,
    scope,
    () => ({ status: 'requested', access_status: 'requested', updated_at: now }),
    'Контур подключения изменился до запроса доступа.',
  );
  await updateChannelManagerPropertyAccessWithinScope(scope, 'requested', now);
  await queueChannelManagerCommunication(
    updated,
    'request_channel_manager_access',
    'Для подготовки импорта нужен доступ к менеджеру каналов. Передайте его безопасным способом — не отправляйте пароль или токен в сообщении.',
    scope,
  );
  return updated;
}

export async function markChannelManagerAccessReceived(
  connectionId: string,
  safeAccessRef?: string | null,
  metadata?: Record<string, unknown>,
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<ChannelManagerConnection> {
  const connection = await getConnection(connectionId);
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  const incomingMetadata = safeMetadata(metadata);
  const ref = validateSafeAccessRef(safeAccessRef);
  const now = new Date().toISOString();
  const updated = await updateChannelManagerConnectionWithinScope(
    connection.id,
    scope,
    (current) => ({
      status: ref ? 'access_received' : 'credential_ref_pending',
      access_status: 'received',
      safe_access_ref: ref,
      metadata: { ...current.metadata, ...incomingMetadata },
      failure_reason: null,
      updated_at: now,
    }),
    'Контур подключения изменился до фиксации полученного доступа.',
  );
  await updateChannelManagerPropertyAccessWithinScope(scope, 'received', now);
  await queueChannelManagerCommunication(
    updated,
    'channel_access_received_acknowledgement',
    'Доступ к менеджеру каналов отмечен как полученный. Пароли и токены в ASI не сохранены.',
    scope,
  );
  return updated;
}

export async function markChannelManagerAccessInvalid(
  connectionId: string,
  reason: string,
  metadata?: Record<string, unknown>,
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<ChannelManagerConnection> {
  const connection = await getConnection(connectionId);
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  const incomingMetadata = safeMetadata(metadata);
  assertNoSecrets(reason);
  const now = new Date().toISOString();
  const updated = await updateChannelManagerConnectionWithinScope(
    connection.id,
    scope,
    (current) => ({
      status: 'blocked',
      access_status: 'invalid',
      safe_access_ref: null,
      failure_reason: text(reason).slice(0, 500),
      metadata: { ...current.metadata, ...incomingMetadata },
      last_failure_at: now,
      updated_at: now,
    }),
    'Контур подключения изменился до фиксации недействительного доступа.',
  );
  await updateChannelManagerPropertyAccessWithinScope(scope, 'invalid', now);
  return updated;
}

export async function getChannelManagerConnectionStatus(ref: string | { connectionId?: string; propertySetupId?: string }): Promise<ChannelManagerConnection | null> {
  const connectionId = typeof ref === 'string' ? ref : ref.connectionId;
  let query = supabase.from('booking_channel_manager_connections').select('*');
  if (connectionId) query = query.eq('id', assertUuid(connectionId, 'ID подключения'));
  else if (typeof ref !== 'string' && ref.propertySetupId) query = query.eq('property_setup_id', assertUuid(ref.propertySetupId, 'ID профиля объекта')).order('updated_at', { ascending: false });
  else throw new Error('Укажите подключение или профиль объекта.');
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapConnection(data as Record<string, unknown>) : null;
}

export async function listChannelManagerConnections(propertySetupId?: string): Promise<ChannelManagerConnection[]> {
  let query = supabase.from('booking_channel_manager_connections').select('*').order('updated_at', { ascending: false });
  if (propertySetupId) query = query.eq('property_setup_id', assertUuid(propertySetupId, 'ID профиля объекта'));
  const { data, error } = await query.limit(100);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map(mapConnection);
}

export async function startChannelImportRun(connectionId: string, importType: ChannelImportType, options?: { dryRun?: boolean; executeProvider?: boolean; metadata?: Record<string, unknown> }): Promise<ChannelImportRun> {
  const connection = await getConnection(connectionId);
  const expectedScope = await resolveChannelManagerConnectionScope(connection);
  if (!(CHANNEL_IMPORT_TYPES as readonly string[]).includes(importType)) throw new Error('Недопустимый тип импорта.');
  if (options?.executeProvider && !CHANNEL_PROVIDER_ADAPTERS[connection.provider].supports_real_api) {
    throw new Error(`Реальный API ${connection.provider} в этой версии не подключён. Используйте ручной снимок JSON.`);
  }
  const now = new Date().toISOString();
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const runMetadata = {
    ...safeMetadata(options?.metadata),
    [IMPORT_RUN_SCOPE_KEY]: serializeChannelManagerScope(expectedScope),
  };
  const { data, error } = await supabase.from('booking_channel_import_runs').insert({
    id: randomUUID(), connection_id: connection.id, provider: connection.provider,
    status: options?.dryRun ? 'dry_run' : 'running', import_type: importType, started_at: now,
    warnings: [], errors: [], metadata: runMetadata, created_at: now, updated_at: now,
  }).select('*').single();
  if (error || !data) throw new Error(error?.message ?? 'Не удалось начать импорт.');
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const { data: updatedConnection, error: connectionError } = await supabase
    .from('booking_channel_manager_connections')
    .update({ last_import_at: now, updated_at: now })
    .eq('id', connection.id)
    .eq('owner_setup_id', expectedScope.ownerSetupId)
    .eq('property_setup_id', expectedScope.propertySetupId)
    .select('id')
    .maybeSingle();
  if (connectionError) throw new Error(connectionError.message);
  if (!updatedConnection) throw Object.assign(new Error('Контур подключения изменился во время запуска импорта.'), { code: 'account_scope_mismatch' });
  return mapRun(data as Record<string, unknown>);
}

export async function completeChannelImportRun(importRunId: string, result: { objects?: number; bookings?: number; calendarDays?: number; prices?: number; warnings?: unknown[]; safeSummary?: string; dryRun?: boolean }, metadata?: Record<string, unknown>): Promise<ChannelImportRun> {
  const id = assertUuid(importRunId, 'ID запуска');
  assertNoSecrets(result);
  const { data: currentRow, error: currentError } = await supabase
    .from('booking_channel_import_runs')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (currentError || !currentRow) throw new Error(currentError?.message ?? 'Запуск импорта не найден.');

  const currentRun = mapRun(currentRow as Record<string, unknown>);
  const expectedScope = parseImportRunScope(currentRun);
  await assertChannelManagerConnectionScopeCurrent(expectedScope);

  const now = new Date().toISOString();
  const warnings = result.warnings ?? [];
  const completionMetadata = {
    ...currentRun.metadata,
    ...safeMetadata(metadata),
    [IMPORT_RUN_SCOPE_KEY]: serializeChannelManagerScope(expectedScope),
  };
  const { data, error } = await supabase.from('booking_channel_import_runs').update({
    status: result.dryRun ? 'dry_run' : warnings.length ? 'completed_with_warnings' : 'completed', finished_at: now,
    imported_objects_count: result.objects ?? 0, imported_bookings_count: result.bookings ?? 0,
    imported_calendar_days_count: result.calendarDays ?? 0, imported_prices_count: result.prices ?? 0,
    warnings, safe_summary: nullableText(result.safeSummary), metadata: completionMetadata, updated_at: now,
  }).eq('id', id).eq('connection_id', expectedScope.connectionId).select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw Object.assign(new Error('Запуск импорта больше не принадлежит исходному подключению.'), { code: 'account_scope_mismatch' });

  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const { data: updatedConnection, error: connectionError } = await supabase
    .from('booking_channel_manager_connections')
    .update({ status: 'import_ready', last_success_at: now, failure_reason: null, updated_at: now })
    .eq('id', expectedScope.connectionId)
    .eq('owner_setup_id', expectedScope.ownerSetupId)
    .eq('property_setup_id', expectedScope.propertySetupId)
    .select('id')
    .maybeSingle();
  if (connectionError) throw new Error(connectionError.message);
  if (!updatedConnection) throw Object.assign(new Error('Контур подключения изменился до завершения импорта.'), { code: 'account_scope_mismatch' });
  return mapRun(data as Record<string, unknown>);
}

export async function failChannelImportRun(importRunId: string, reason: string, metadata?: Record<string, unknown>): Promise<ChannelImportRun> {
  const id = assertUuid(importRunId, 'ID запуска');
  assertNoSecrets(reason);
  const { data: currentRow, error: currentError } = await supabase
    .from('booking_channel_import_runs')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (currentError || !currentRow) throw new Error(currentError?.message ?? 'Запуск импорта не найден.');

  const currentRun = mapRun(currentRow as Record<string, unknown>);
  const expectedScope = parseImportRunScope(currentRun);
  await assertChannelManagerConnectionScopeCurrent(expectedScope);

  const now = new Date().toISOString();
  const failureMetadata = {
    ...currentRun.metadata,
    ...safeMetadata(metadata),
    [IMPORT_RUN_SCOPE_KEY]: serializeChannelManagerScope(expectedScope),
  };
  const { data, error } = await supabase.from('booking_channel_import_runs').update({
    status: 'failed', finished_at: now, errors: [text(reason).slice(0, 500)], safe_summary: 'Импорт не завершён.',
    metadata: failureMetadata, updated_at: now,
  }).eq('id', id).eq('connection_id', expectedScope.connectionId).select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw Object.assign(new Error('Запуск импорта больше не принадлежит исходному подключению.'), { code: 'account_scope_mismatch' });

  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  const { data: updatedConnection, error: connectionError } = await supabase
    .from('booking_channel_manager_connections')
    .update({ status: 'import_failed', last_failure_at: now, failure_reason: text(reason).slice(0, 500), updated_at: now })
    .eq('id', expectedScope.connectionId)
    .eq('owner_setup_id', expectedScope.ownerSetupId)
    .eq('property_setup_id', expectedScope.propertySetupId)
    .select('id')
    .maybeSingle();
  if (connectionError) throw new Error(connectionError.message);
  if (!updatedConnection) throw Object.assign(new Error('Контур подключения изменился до фиксации ошибки импорта.'), { code: 'account_scope_mismatch' });
  return mapRun(data as Record<string, unknown>);
}

export type ChannelImportEntityTable='booking_channel_imported_objects'|'booking_channel_imported_bookings'|'booking_channel_calendar_snapshots';
/** All imported-entity changes go through the database lease transaction. */
export async function mutateChannelImportEntities(scope:ChannelManagerCanonicalScope,table:ChannelImportEntityTable,action:'upsert'|'update'|'delete',values:Record<string,unknown>[],runId?:string):Promise<number>{
 const active=currentChannelImportWriteFence();
 if(active&&(active.scope.connectionId!==scope.connectionId||(runId&&active.runId!==runId)))throw Error('channel_import_scope_mismatch');
 const owner=runId??active?.runId??null;
 if(values.length===0)return 0;
 if(values.length>MAX_SNAPSHOT_ROWS)throw Error('channel_import_mutation_limit');
 assertNoSecrets(values);
 const {data,error}=await supabase.rpc('booking_cm_mutate_import_entities_v1',{p_scope:scope,p_run_id:owner,p_entity:table,p_action:action,p_values:values});
 if(error||data!==values.length){
  const message=error?.message??'channel_import_mutation_failed';
  if(['channel_import_scope_mismatch','channel_import_record_scope_mismatch','channel_import_mutation_scope_lost'].includes(message))throw Object.assign(new Error(message),{code:'account_scope_mismatch'});
  throw Error(message);
 }
 return data;
}
export async function mutateChannelImportEntitiesForConnection(connectionId:string,table:ChannelImportEntityTable,action:'upsert'|'update'|'delete',values:Record<string,unknown>[],runId?:string):Promise<number>{
 const scope=await resolveChannelManagerConnectionScope(await getConnection(connectionId));
 return mutateChannelImportEntities(scope,table,action,values,runId);
}

export async function importChannelObjects(connectionId: string, objects: Array<Record<string, unknown>>, options?: { importRunId?: string }): Promise<number> {
  const connection = await getConnection(connectionId);
  const expectedScope = await resolveChannelManagerConnectionScope(connection);
  if (!Array.isArray(objects) || objects.length > MAX_SNAPSHOT_ROWS) throw new Error('Слишком много объектов в одном импорте.');
  assertNoSecrets(objects);
  const now = new Date().toISOString();
  const { data: existingRows } = await supabase.from('booking_channel_imported_objects').select('*').eq('connection_id', connection.id);
  const existingByExternalId = new Map(((existingRows ?? []) as Record<string, unknown>[]).map((row) => [text(row.external_object_id), row]));
  const rows = objects.map((item) => {
    const externalId = text(item.external_object_id ?? item.externalObjectId ?? item.id);
    if (!externalId) throw new Error('У каждого объекта должен быть внешний ID.');
    const existing = existingByExternalId.get(externalId);
    return {
      id: existing?.id ?? randomUUID(), connection_id: connection.id, import_run_id: options?.importRunId ?? null, provider: connection.provider,
      external_object_id: externalId, external_listing_id: nullableText(item.external_listing_id ?? item.externalListingId),
      matched_property_setup_id: existing?.matched_property_setup_id ?? null, matched_property_id: existing?.matched_property_id ?? null,
      match_status: existing?.match_status ?? 'unmatched',
      title: nullableText(item.title ?? item.name), city: nullableText(item.city),
      safe_address_summary: nullableText(item.safe_address_summary ?? item.safeAddressSummary ?? item.address),
      capacity: numberOrNull(item.capacity ?? item.guest_capacity), status: ['active', 'inactive', 'draft', 'blocked'].includes(text(item.status)) ? text(item.status) : 'unknown',
      raw_snapshot: item, created_at: existing?.created_at ?? now, updated_at: now,
    };
  });
  if (!rows.length) return 0;
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  return mutateChannelImportEntities(expectedScope,'booking_channel_imported_objects','upsert',rows,options?.importRunId);
}

function validatedContactRevision(value:unknown):number {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)throw Error('invalid_contact_revision');
  return value;
}

export async function importChannelBookings(connectionId: string, bookings: Array<Record<string, unknown>>, options?: { importRunId?: string; authoritativeRevision?: number; trustedContactRevisions?: boolean }): Promise<number> {
  const connection = await getConnection(connectionId);
  const expectedScope = await resolveChannelManagerConnectionScope(connection);
  if(options?.authoritativeRevision!==undefined&&(!Number.isSafeInteger(options.authoritativeRevision)||options.authoritativeRevision<1))throw Error('invalid_source_revision');
  if (!Array.isArray(bookings) || bookings.length > MAX_SNAPSHOT_ROWS) throw new Error('Слишком много броней в одном импорте.');
  assertNoSecrets(bookings);
  const now = new Date().toISOString();
  const { data: existingRows } = await supabase.from('booking_channel_imported_bookings').select('*').eq('connection_id', connection.id);
  const existingByExternalId = new Map(((existingRows ?? []) as Record<string, unknown>[]).map((row) => [text(row.external_booking_id), row]));
  const rows = bookings.map((item) => {
    const externalId = text(item.external_booking_id ?? item.externalBookingId ?? item.id);
    if (!externalId) throw new Error('У каждой брони должен быть внешний ID.');
    const existing = existingByExternalId.get(externalId);
    return {
      id: existing?.id ?? randomUUID(), connection_id: connection.id, import_run_id: options?.importRunId ?? null, provider: connection.provider,
      external_booking_id: externalId, external_object_id: nullableText(item.external_object_id ?? item.externalObjectId),
      ...(options?.trustedContactRevisions&&item.external_revision!==undefined?{external_revision:validatedContactRevision(item.external_revision)}:{}),
      ...(options?.authoritativeRevision!==undefined&&['sutochno','avito'].includes(connection.sourceId)?{snapshot_revision:options.authoritativeRevision}:{}),
      ...(options?.trustedContactRevisions&&item.contact_revision!==undefined?{contact_revision:validatedContactRevision(item.contact_revision)}:{}),
      matched_booking_id: existing?.matched_booking_id ?? null, matched_property_setup_id: existing?.matched_property_setup_id ?? null,
      guest_safe_name: nullableText(item.guest_safe_name ?? item.guestName),
      guest_contact_ref: nullableText(item.guest_contact_ref ?? item.guestContactRef), checkin_date: normalizeDate(item.checkin_date ?? item.checkIn),
      checkout_date: normalizeDate(item.checkout_date ?? item.checkOut), guest_count: numberOrNull(item.guest_count ?? item.guestCount),
      status: ['new', 'confirmed', 'cancelled', 'modified'].includes(text(item.status)) ? text(item.status) : 'unknown',
      match_status: existing?.match_status ?? 'unmatched', raw_snapshot: item, created_at: existing?.created_at ?? now, updated_at: now,
    };
  });
  if (!rows.length) return 0;
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  return mutateChannelImportEntities(expectedScope,'booking_channel_imported_bookings','upsert',rows,options?.importRunId);
}

export async function importChannelCalendar(connectionId: string, calendarRows: Array<Record<string, unknown>>, options?: { importRunId?: string; pricing?: boolean }): Promise<number> {
  const connection = await getConnection(connectionId);
  const expectedScope = await resolveChannelManagerConnectionScope(connection);
  if (!Array.isArray(calendarRows) || calendarRows.length > MAX_SNAPSHOT_ROWS) throw new Error('Слишком много строк календаря в одном импорте.');
  assertNoSecrets(calendarRows);
  const now = new Date().toISOString();
  const rows = await Promise.all(calendarRows.map(async (item) => {
    const objectId = text(item.external_object_id ?? item.externalObjectId ?? item.object_id);
    const date = normalizeDate(item.date);
    if (!objectId || !date) throw new Error('Для календаря нужны внешний ID объекта и дата.');
    const { data: existing } = await supabase.from('booking_channel_calendar_snapshots').select('*').eq('connection_id', connection.id).eq('external_object_id', objectId).eq('date', date).maybeSingle();
    const availability = text(item.availability_status ?? item.availability);
    return {
      id: existing?.id ?? randomUUID(), connection_id: connection.id, import_run_id: options?.importRunId ?? null, provider: connection.provider,
      external_object_id: objectId, date,
      availability_status: ['available', 'blocked', 'booked'].includes(availability) ? availability : existing?.availability_status ?? 'unknown',
      min_stay: numberOrNull(item.min_stay ?? item.minStay) ?? existing?.min_stay ?? null,
      price_amount: numberOrNull(item.price_amount ?? item.price) ?? existing?.price_amount ?? null,
      currency: nullableText(item.currency) ?? existing?.currency ?? null,
      raw_snapshot: { ...((existing?.raw_snapshot as Record<string, unknown>) ?? {}), ...item, snapshot_kind: options?.pricing ? 'pricing' : 'calendar' },
      created_at: existing?.created_at ?? now, updated_at: now,
    };
  }));
  if (!rows.length) return 0;
  await assertChannelManagerConnectionScopeCurrent(expectedScope);
  return mutateChannelImportEntities(expectedScope,'booking_channel_calendar_snapshots','upsert',rows,options?.importRunId);
}

/**
 * Availability and prices share a physical row. Replace both projections
 * together, and delete a row only when neither projection still contains it.
 */
export async function replaceChannelCalendarSnapshot(
  scope: ChannelManagerCanonicalScope,
  coverage: { externalObjectId: string; dateFrom: string; dateTo: string },
  streams: { calendar: Record<string, unknown>[]; pricing: Record<string, unknown>[] },
  runId: string,
  fence: { scope: string; revision: number; digest: string; kind: 'incremental' },
  sutochnoBookings?: Record<string,unknown>[],
): Promise<void> {
  const { externalObjectId, dateFrom, dateTo } = coverage;
  const desired = new Map<string, { calendar?: Record<string, unknown>; pricing?: Record<string, unknown> }>();
  if (dateFrom !== normalizeDate(dateFrom) || dateTo !== normalizeDate(dateTo) || dateFrom > dateTo) {
    throw new Error('offline_snapshot_calendar_scope_mismatch');
  }
  for (const kind of ['calendar', 'pricing'] as const) {
    if (streams[kind].length > MAX_SNAPSHOT_ROWS) throw new Error('offline_snapshot_calendar_unavailable');
    for (const row of streams[kind]) {
      const date = normalizeDate(row.date);
      if (row.external_object_id !== externalObjectId || !date || date < dateFrom || date > dateTo || desired.get(date)?.[kind]) {
        throw new Error('offline_snapshot_calendar_scope_mismatch');
      }
      desired.set(date, { ...desired.get(date), [kind]: row });
    }
  }
  if (desired.size > MAX_SNAPSHOT_ROWS) throw new Error('offline_snapshot_calendar_unavailable');
  assertNoSecrets(streams);
  const rows = [...desired.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([date,{calendar,pricing}]) => ({
    date,
    availability_status: calendar?.availability_status ?? 'unknown',
    min_stay: pricing?.min_stay ?? calendar?.min_stay ?? null,
    price_amount: pricing?.price_amount ?? null,
    currency: pricing?.currency ?? null,
    raw_snapshot: { snapshot_kind: 'authoritative', calendar: calendar ?? null, pricing: pricing ?? null },
  }));
  // A single database statement owns validation, locking and all mutations.
  // Never fall back to per-row requests on missing RPC or ambiguous response.
  if(sutochnoBookings!==undefined){
    if(!externalObjectId.startsWith('sutochno:')||sutochnoBookings.length>MAX_SNAPSHOT_ROWS)throw Error('sutochno_snapshot_invalid');
    assertNoSecrets(sutochnoBookings);
  }
  const { data, error } = await supabase.rpc(sutochnoBookings===undefined?'booking_cm_replace_calendar_atomic_v1':'booking_cm_replace_sutochno_import_atomic_v1', {
    p_connection_id: scope.connectionId, p_expected_scope: scope, p_run_id: runId,
    p_expected_fence: fence, p_external_object_id: externalObjectId,
    p_date_from: dateFrom, p_date_to: dateTo, p_rows: rows,
    ...(sutochnoBookings!==undefined?{p_bookings:sutochnoBookings}:{}),
  });
  if (error || data !== true) throw new Error('offline_snapshot_calendar_atomic_failed');
}

export function validateManualChannelSnapshot(snapshot: ManualChannelSnapshot): Required<ManualChannelSnapshot> {
  assertNoSecrets(snapshot);
  const size = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
  if (size > MAX_SNAPSHOT_BYTES) throw new Error('Снимок слишком большой. Максимальный размер — 1 МБ.');
  const normalized = {
    objects: Array.isArray(snapshot.objects) ? snapshot.objects : [], bookings: Array.isArray(snapshot.bookings) ? snapshot.bookings : [],
    calendar: Array.isArray(snapshot.calendar) ? snapshot.calendar : [], pricing: Array.isArray(snapshot.pricing) ? snapshot.pricing : [],
  };
  if (Object.values(normalized).some((rows) => rows.length > MAX_SNAPSHOT_ROWS)) throw new Error('В одном разделе снимка должно быть не более 500 строк.');
  return normalized;
}

/** @deprecated Prefer validateManualChannelSnapshot — kept for local call-site clarity. */
function validateSnapshot(snapshot: ManualChannelSnapshot): Required<ManualChannelSnapshot> {
  return validateManualChannelSnapshot(snapshot);
}

export async function registerManualChannelSnapshot(connectionId: string, snapshot: ManualChannelSnapshot, metadata?: Record<string, unknown>): Promise<{ run: ChannelImportRun; summary: Record<string, number>; conflicts: ChannelImportConflict[] }> {
  const connection = await getConnection(connectionId);
  const expectedScope = await resolveChannelManagerConnectionScope(connection);
  if (connection.provider !== 'manual' && !CHANNEL_PROVIDER_ADAPTERS[connection.provider].supports_real_api) {
    // A provider-labelled connection may still use the honest manual fallback.
  }
  const normalized = validateSnapshot(snapshot);
  const run = await startChannelImportRun(connection.id, 'manual_snapshot', { metadata: safeMetadata(metadata) });
  try {
    const objects = await importChannelObjects(connection.id, normalized.objects, { importRunId: run.id });
    const bookings = await importChannelBookings(connection.id, normalized.bookings, { importRunId: run.id });
    const calendar = await importChannelCalendar(connection.id, normalized.calendar, { importRunId: run.id });
    const prices = await importChannelCalendar(connection.id, normalized.pricing, { importRunId: run.id, pricing: true });
    await reconcileImportedObjects(connection.id);
    await reconcileImportedBookings(connection.id);
    const availabilityChecks = await auditChannelImportAvailability(connection.id);
    const conflicts = await getChannelImportConflicts(connection.id);
    for (const check of availabilityChecks) {
      if (check.status === 'no_conflict') continue;
      conflicts.push({
        type: 'availability_conflict',
        severity: check.status === 'confirmed_conflict' ? 'blocker' : 'warning',
        message: check.safeSummary,
      });
    }
    const completed = await completeChannelImportRun(run.id, {
      objects, bookings, calendarDays: calendar, prices, warnings: conflicts,
      safeSummary: `Импортировано: объектов ${objects}, броней ${bookings}, строк календаря ${calendar}, цен ${prices}.`,
    });
    await assertChannelManagerConnectionScopeCurrent(expectedScope);
    const currentConnection = await getConnection(connection.id);
    await assertChannelManagerConnectionScopeCurrent(expectedScope);
    const { lastManualSnapshot: _omitFullSnapshot, ...safeConnectionMetadata } = currentConnection.metadata;
    const { data: updatedConnection, error: connectionError } = await supabase
      .from('booking_channel_manager_connections')
      .update({
        metadata: {
          ...safeConnectionMetadata,
          liveCore: currentConnection.metadata?.liveCore === true,
          lastManualSnapshotReceipt: {
            snapshotHash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
            sourceImportRunId: completed.id,
            rowCounts: { objects, bookings, calendar, pricing: prices },
            receivedAt: new Date().toISOString(),
          },
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', connection.id)
      .eq('owner_setup_id', expectedScope.ownerSetupId)
      .eq('property_setup_id', expectedScope.propertySetupId)
      .select('*')
      .maybeSingle();
    if (connectionError) throw new Error(connectionError.message);
    if (!updatedConnection) throw Object.assign(new Error('Контур подключения изменился до фиксации snapshot receipt.'), { code: 'account_scope_mismatch' });
    await assertChannelManagerConnectionScopeCurrent(expectedScope);
    await queueChannelManagerCommunication(
      mapConnection(updatedConnection as Record<string, unknown>),
      conflicts.length ? 'channel_import_needs_review_notice' : 'channel_import_completed_notice',
      conflicts.length ? `Импорт менеджера каналов завершён. Нужна проверка: ${conflicts.length} несоответствий.` : 'Импорт менеджера каналов завершён без найденных несоответствий.',
      expectedScope,
    );
    return { run: completed, summary: { objects, bookings, calendar, prices }, conflicts };
  } catch (error) {
    await failChannelImportRun(run.id, error instanceof Error ? error.message : 'Ошибка ручного импорта.');
    throw error;
  }
}

function activeImportRunPatch(connectionId:string,explicit?:string):Record<string,string>{
 const active=currentChannelImportWriteFence();
 if(active&&(active.scope.connectionId!==connectionId||(explicit&&explicit!==active.runId)))throw Error('channel_import_scope_mismatch');
 const id=explicit??active?.runId;
 return id?{import_run_id:id}:{};
}

export async function reconcileImportedObjects(connectionId: string, importRunId?: string): Promise<{ matched: number; possible: number; unmatched: number }> {
  const connection = await getConnection(connectionId);
  const scope = await resolveChannelManagerConnectionScope(connection);
  const [{ data: objects, error: objectsError }, { data: setups, error: setupsError }] = await Promise.all([
    supabase.from('booking_channel_imported_objects').select('*').eq('connection_id', connection.id).neq('match_status', 'ignored'),
    supabase.from('booking_property_setup_profiles').select('*').eq('owner_setup_id', scope.ownerSetupId),
  ]);
  if (objectsError || setupsError) throw new Error(objectsError?.message ?? setupsError?.message ?? 'Не удалось сверить объекты.');
  let matched = 0; let possible = 0; let unmatched = 0;
  for (const object of (objects ?? []) as Record<string, unknown>[]) {
    const raw = (object.raw_snapshot as Record<string, unknown>) ?? {};
    const requestedSetupId = nullableText(raw.property_setup_id ?? raw.propertySetupId);
    const exact = requestedSetupId ? (setups ?? []).find((setup) => setup.id === requestedSetupId) : null;
    const title = text(object.title).toLowerCase(); const city = text(object.city).toLowerCase(); const capacity = numberOrNull(object.capacity);
    const candidates = (setups ?? []).filter((setup) => text(setup.title).toLowerCase() === title && text(setup.address_city).toLowerCase() === city);
    const high = exact ?? candidates.find((setup) => capacity !== null && Number(setup.guest_capacity) === capacity);
    const tentative = !high && candidates.length === 1 ? candidates[0] : null;
    const status = high ? 'matched' : tentative ? 'possible_match' : 'unmatched';
    if (status === 'matched') matched += 1; else if (status === 'possible_match') possible += 1; else unmatched += 1;
    await mutateChannelImportEntities(scope,'booking_channel_imported_objects','update',[{id:object.id,
      ...activeImportRunPatch(connection.id,importRunId),
      match_status: status, matched_property_setup_id: high?.id ?? tentative?.id ?? null,
      matched_property_id: high?.property_id ?? tentative?.property_id ?? null, updated_at: new Date().toISOString(),
    }],importRunId);
  }
  return { matched, possible, unmatched };
}

export async function reconcileImportedBookings(
  connectionId: string,
  options?: {
    connectionId?: string;
    externalBookingIds?: string[] | null;
    propertyId?: string | null;
    accountId?: string | null;
    importRunId?: string;
  },
): Promise<{ matched: number; possibleDuplicates: number; unmatched: number; blockers: ChannelImportConflict[] }> {
  const connection = await getConnection(connectionId);
  const scope = await resolveChannelManagerConnectionScope(connection);
  const requestedConnectionId = nullableText(options?.connectionId);
  const requestedPropertyId = nullableText(options?.propertyId);
  const requestedAccountId = nullableText(options?.accountId);
  if (requestedConnectionId && requestedConnectionId !== connection.id) {
    throw Object.assign(new Error('Подключение не совпадает с canonical контуром.'), { code: 'account_scope_mismatch' });
  }
  if (requestedPropertyId && scope.propertyId && requestedPropertyId !== scope.propertyId) {
    throw Object.assign(new Error('Объект не совпадает с canonical контуром подключения.'), { code: 'account_scope_mismatch' });
  }
  if (requestedAccountId && scope.accountId && requestedAccountId !== scope.accountId) {
    throw Object.assign(new Error('Аккаунт не совпадает с canonical контуром подключения.'), { code: 'account_scope_mismatch' });
  }
  let query = supabase
    .from('booking_channel_imported_bookings')
    .select('*')
    .eq('connection_id', connection.id)
    .neq('match_status', 'ignored');
  if (Array.isArray(options?.externalBookingIds)) {
    if (options.externalBookingIds.length === 0) {
      return { matched: 0, possibleDuplicates: 0, unmatched: 0, blockers: [] };
    }
    query = query.in('external_booking_id', options.externalBookingIds);
  }
  const { data: bookings, error } = await query;
  if (error) throw new Error(error.message);
  const propertyId = requestedPropertyId || scope.propertyId;
  const accountId = requestedAccountId || scope.accountId;
  let matched = 0; let possibleDuplicates = 0; let unmatched = 0;
  const blockers: ChannelImportConflict[] = [];
  for (const booking of (bookings ?? []) as Record<string, unknown>[]) {
    if (!propertyId) {
      unmatched += 1;
      blockers.push({ type: 'connection_scope_invalid', severity: 'blocker', entityId: text(booking.id), message: 'Нет canonical property для безопасной сверки.' });
      continue;
    }
    if (booking.matched_booking_id) {
      if (propertyId) {
        let existingMatchQuery = supabase
          .from('booking_ops_records')
          .select('id,account_id,property_id')
          .eq('id', text(booking.matched_booking_id))
          .eq('property_id', propertyId);
        if (accountId) existingMatchQuery = existingMatchQuery.eq('account_id', accountId);
        const { data: existingMatch } = await existingMatchQuery.maybeSingle();
        if (!existingMatch) {
          // Keep the invalid pointer available for operator resolution and
          // fail closed on every retry until that evidence is corrected.
          unmatched += 1;
          blockers.push({
            type: 'account_scope_mismatch',
            severity: 'blocker',
            entityId: text(booking.id),
            message: 'matched_booking_id указывает на бронь вне контура подключения.',
          });
          continue;
        }
      }
      if (booking.match_status === 'possible_duplicate') possibleDuplicates += 1;
      else matched += 1;
      continue;
    }
    let byReferenceQuery = supabase
      .from('booking_ops_records')
      .select('id')
      .eq('booking_id', text(booking.external_booking_id))
      .eq('property_id', propertyId);
    if (accountId) byReferenceQuery = byReferenceQuery.eq('account_id', accountId);
    const { data: byReference } = await byReferenceQuery.limit(1).maybeSingle();
    let status = byReference ? 'matched' : 'unmatched'; let bookingId = byReference?.id ?? null;
    if (!byReference && booking.checkin_date && booking.checkout_date) {
      const { data: importedObject } = booking.external_object_id
        ? await supabase.from('booking_channel_imported_objects').select('matched_property_id').eq('connection_id', connection.id).eq('external_object_id', booking.external_object_id).maybeSingle()
        : { data: null };
      let overlapQuery = supabase.from('booking_ops_records').select('id').gte('check_in_at', `${booking.checkin_date}T00:00:00.000Z`).lte('check_in_at', `${booking.checkin_date}T23:59:59.999Z`).gte('check_out_at', `${booking.checkout_date}T00:00:00.000Z`).lte('check_out_at', `${booking.checkout_date}T23:59:59.999Z`);
      const overlapPropertyId = propertyId || nullableText(importedObject?.matched_property_id);
      if (overlapPropertyId) overlapQuery = overlapQuery.eq('property_id', overlapPropertyId);
      if (accountId) overlapQuery = overlapQuery.eq('account_id', accountId);
      if (booking.guest_safe_name) overlapQuery = overlapQuery.eq('guest_name', booking.guest_safe_name);
      const { data: overlap } = await overlapQuery.limit(2);
      if ((overlap ?? []).length) { status = 'possible_duplicate'; bookingId = overlap?.[0]?.id ?? null; }
    }
    if (status === 'matched') matched += 1; else if (status === 'possible_duplicate') possibleDuplicates += 1; else unmatched += 1;
    await mutateChannelImportEntities(scope,'booking_channel_imported_bookings','update',[{id:booking.id,...activeImportRunPatch(connection.id,options?.importRunId),match_status:status,matched_booking_id:bookingId,updated_at:new Date().toISOString()}],options?.importRunId);
  }
  return { matched, possibleDuplicates, unmatched, blockers };
}

export type ChannelImportConflict = { type: string; severity: 'warning' | 'blocker'; entityId?: string; message: string };

export async function getChannelImportConflicts(connectionId: string): Promise<ChannelImportConflict[]> {
  const connection = await getConnection(connectionId);
  const scope = await resolveChannelManagerConnectionScope(connection);
  const [{ data: objects, error: objectsError }, { data: bookings, error: bookingsError }, { data: calendar, error: calendarError }] = await Promise.all([
    supabase.from('booking_channel_imported_objects').select('id,match_status').eq('connection_id', connection.id),
    supabase.from('booking_channel_imported_bookings').select('id,match_status,matched_booking_id').eq('connection_id', connection.id),
    supabase.from('booking_channel_calendar_snapshots').select('id,external_object_id,date,price_amount,availability_status').eq('connection_id', connection.id),
  ]);
  if(objectsError||bookingsError||calendarError)throw new Error('channel_import_conflict_evidence_unavailable');
  const conflicts: ChannelImportConflict[] = [];
  for (const item of objects ?? []) if (item.match_status === 'unmatched' || item.match_status === 'possible_match') conflicts.push({ type: 'object_not_confirmed', severity: 'warning', entityId: item.id, message: 'Объект импорта не сопоставлен однозначно.' });
  for (const item of bookings ?? []) if (item.match_status === 'unmatched' || item.match_status === 'possible_duplicate') conflicts.push({ type: item.match_status === 'possible_duplicate' ? 'possible_duplicate_booking' : 'booking_missing_in_asi', severity: 'warning', entityId: item.id, message: item.match_status === 'possible_duplicate' ? 'Возможен дубликат брони.' : 'Бронь есть в импорте, но ещё не создана в ASI.' });
  for (const item of calendar ?? []) if (item.price_amount === null) conflicts.push({ type: 'price_missing', severity: 'warning', entityId: item.id, message: 'Для даты не указана цена.' });
  const confirmedBookings = ((bookings ?? []) as Record<string, unknown>[]).filter((item) => ['unmatched', 'matched', 'imported_to_booking_ops'].includes(text(item.match_status)));
  const { data: importedBookingRows, error: importedBookingError } = await supabase.from('booking_channel_imported_bookings').select('id,external_object_id,checkin_date,status,matched_booking_id').eq('connection_id', connection.id);
  if(importedBookingError)throw new Error('channel_import_conflict_evidence_unavailable');
  for (const booking of importedBookingRows ?? []) {
    const availableDay = (calendar ?? []).find((day) => day.availability_status === 'available' && day.date === booking.checkin_date && day.external_object_id === booking.external_object_id);
    if (booking.status !== 'cancelled' && availableDay) conflicts.push({ type: 'availability_mismatch', severity: 'warning', entityId: booking.id, message: 'На дату существующей брони календарь показывает доступность.' });
  }
  if (!objects?.length) conflicts.push({ type: 'setup_object_not_present_in_cm', severity: 'warning', message: 'В импорте нет объектов для сверки.' });
  if (scope.propertyId) {
    let asiBookingsQuery = supabase.from('booking_ops_records').select('id').eq('property_id', scope.propertyId);
    if (scope.accountId) asiBookingsQuery = asiBookingsQuery.eq('account_id', scope.accountId);
    const { data: asiBookings, error: asiBookingError } = await asiBookingsQuery;
    if(asiBookingError)throw new Error('channel_import_conflict_evidence_unavailable');
    const importedIds = new Set(confirmedBookings.map((item) => text(item.matched_booking_id)).filter(Boolean));
    for (const booking of asiBookings ?? []) if (!importedIds.has(text(booking.id))) conflicts.push({ type: 'booking_missing_in_cm', severity: 'warning', entityId: booking.id, message: 'Бронь есть в ASI, но отсутствует в снимке менеджера каналов.' });
  }
  return conflicts;
}

export async function getChannelImportReadiness(propertySetupId: string): Promise<Record<string, unknown>> {
  const connection = await getChannelManagerConnectionStatus({ propertySetupId });
  if (!connection) return { ready: false, status: 'not_initialized', blockers: ['Подключение не создано.'], conflicts: [] };
  const [conflicts, { count: objects }, { count: bookings }, { count: calendar }] = await Promise.all([
    getChannelImportConflicts(connection.id),
    supabase.from('booking_channel_imported_objects').select('id', { count: 'exact', head: true }).eq('connection_id', connection.id),
    supabase.from('booking_channel_imported_bookings').select('id', { count: 'exact', head: true }).eq('connection_id', connection.id),
    supabase.from('booking_channel_calendar_snapshots').select('id', { count: 'exact', head: true }).eq('connection_id', connection.id),
  ]);
  const blockers = await getChannelManagerBlockers(connection.id);
  return { ready: blockers.length === 0, status: connection.status, accessStatus: connection.accessStatus, objects: objects ?? 0, bookings: bookings ?? 0, calendar: calendar ?? 0, conflicts, blockers, nextAction: blockers[0] ?? (conflicts.length ? 'Проверить расхождения.' : 'Импорт готов к передаче в следующий этап.') };
}

export async function getChannelManagerBlockers(propertySetupIdOrConnectionId: string): Promise<string[]> {
  const id = assertUuid(propertySetupIdOrConnectionId);
  let connection = await getChannelManagerConnectionStatus({ connectionId: id });
  if (!connection) connection = await getChannelManagerConnectionStatus({ propertySetupId: id });
  if (!connection) return ['Подключение не создано.'];
  const blockers: string[] = [];
  if (!['received'].includes(connection.accessStatus) && connection.provider !== 'manual') blockers.push('Безопасная ссылка на доступ не подтверждена.');
  if (connection.status === 'blocked' || connection.accessStatus === 'invalid') blockers.push('Подключение заблокировано или доступ недействителен.');
  if (!connection.lastSuccessAt) blockers.push('Успешный импорт ещё не выполнен.');
  return blockers;
}

/** Standalone manual create is atomic too. The live importer already owns
 * its property lease and, for Sutochno, its transaction. Never open a nested
 * client in that case. */
export async function createBookingFromImportedChannelBooking(importedBookingId:string,options?:Parameters<typeof createBookingFromImportedChannelBookingRunning>[1]):Promise<Record<string,unknown>>{
 if(currentImportTransaction()||currentChannelImportWriteFence())return createBookingFromImportedChannelBookingRunning(importedBookingId,options);
 const id=assertUuid(importedBookingId,'ID импортированной брони');
 const initial=await supabase.from('booking_channel_imported_bookings').select('id,connection_id,provider,external_booking_id,updated_at').eq('id',id).maybeSingle();
 if(initial.error||!initial.data)throw Error('imported_booking_not_found');
 if(options?.connectionId&&options.connectionId!==text(initial.data.connection_id))throw connectionScopeMismatch('Импортированная бронь принадлежит другому подключению.');
 const initialRow=initial.data;
 const expected=await getConnection(text(initialRow.connection_id));
 return runSutochnoImportTransaction(async()=>{
  const actual=await getConnection(expected.id);
  if(actual.ownerSetupId!==expected.ownerSetupId||actual.propertySetupId!==expected.propertySetupId||actual.provider!==expected.provider||actual.sourceId!==expected.sourceId||actual.providerAccountRef!==expected.providerAccountRef||actual.metadata.accountId!==expected.metadata.accountId||Date.parse(actual.updatedAt)!==Date.parse(expected.updatedAt))throw Error('channel_import_database_binding_mismatch');
  const current=await supabase.from('booking_channel_imported_bookings').select('id,connection_id,provider,external_booking_id,updated_at').eq('id',id).maybeSingle();
  if(current.error||!current.data||(['id','connection_id','provider','external_booking_id'] as const).some(k=>current.data?.[k]!==initialRow[k])||String(current.data.updated_at??'')!==String(initialRow.updated_at??''))throw Error('channel_import_database_binding_mismatch');
  return createBookingFromImportedChannelBookingRunning(id,options);
 });
}
async function createBookingFromImportedChannelBookingRunning(
  importedBookingId: string,
  options?: {
    force?: boolean;
    reservationMetadata?: Record<string, unknown> | null;
    connectionId?: string | null;
    propertyId?: string | null;
    accountId?: string | null;
  },
): Promise<Record<string, unknown>> {
  const id = assertUuid(importedBookingId, 'ID импортированной брони');
  const { data: imported, error } = await supabase.from('booking_channel_imported_bookings').select('*').eq('id', id).maybeSingle();
  if (error || !imported) throw new Error('Импортированная бронь не найдена.');
  const expectedConnectionId = nullableText(options?.connectionId);
  if (expectedConnectionId && expectedConnectionId !== text(imported.connection_id)) {
    throw Object.assign(new Error('Импортированная бронь принадлежит другому подключению.'), {
      code: 'account_scope_mismatch',
    });
  }

  const connection = await getConnection(text(imported.connection_id));
  const { data: object } = imported.external_object_id
    ? await supabase.from('booking_channel_imported_objects').select('*').eq('connection_id', imported.connection_id).eq('external_object_id', imported.external_object_id).maybeSingle()
    : { data: null };
  const canonicalPropertyId = nullableText(options?.propertyId) || nullableText(object?.matched_property_id);
  const canonicalAccountId = nullableText(options?.accountId) || nullableText(connection.metadata?.accountId);
  if (!canonicalAccountId || !canonicalPropertyId) {
    throw Object.assign(
      new Error('Для создания брони из Channel Manager нужны canonical accountId и propertyId.'),
      { code: 'connection_scope_invalid' },
    );
  }

  const externalBookingId = text(imported.external_booking_id);
  if (!externalBookingId) {
    throw Object.assign(new Error('У импортированной брони нет external booking ID.'), {
      code: 'channel_manager_intake_identity_missing',
    });
  }

  if (imported.matched_booking_id && !options?.force) {
    const { data: existingMatch } = await supabase
      .from('booking_ops_records')
      .select('id,account_id,property_id,booking_id')
      .eq('id', text(imported.matched_booking_id))
      .eq('account_id', canonicalAccountId)
      .eq('property_id', canonicalPropertyId)
      .maybeSingle();
    if (!existingMatch) {
      throw Object.assign(
        new Error('matched_booking_id указывает на бронь вне canonical контура.'),
        { code: 'account_scope_mismatch' },
      );
    }
    return { created: false, duplicate: true, bookingId: text(existingMatch.id) };
  }

  const canonicalScope=await resolveChannelManagerConnectionScope(connection);
  if(canonicalScope.propertyId!==canonicalPropertyId||(canonicalScope.accountId&&canonicalScope.accountId!==canonicalAccountId))throw connectionScopeMismatch('Бронь вне контура подключения.');
  const scope={...canonicalScope,accountId:canonicalAccountId};
  const active=currentChannelImportWriteFence();
  if(active&&(active.scope.connectionId!==scope.connectionId||active.scope.accountId!==scope.accountId||active.scope.propertyId!==scope.propertyId))throw connectionScopeMismatch('Аренда вне контура подключения.');
  const token=active?.runId??randomUUID();
  const begin=active?await supabase.rpc('booking_cm_assert_record_lease_v1',{p_scope:scope,p_run_id:token}):await supabase.rpc('booking_cm_begin_manual_booking_v1',{p_scope:scope,p_imported_id:id,p_token:token});
  if(begin.error||(!active&&begin.data!==true)||(active&&!begin.data))throw Object.assign(Error(begin.error?.message??'channel_import_lease_lost'),{code:'execution_guard'});
  let success=false;
  try{
    const outcome=await withChannelImportWriteFence({scope,runId:token},async()=>{
      // The first read identifies the lease scope only. Reject a changed row
      // rather than applying a pre-lease observation to the shared intake.
      const fresh=await supabase.from('booking_channel_imported_bookings').select('*').eq('id',id).eq('connection_id',connection.id).maybeSingle();
      if(fresh.error||!fresh.data||['provider','external_booking_id','external_object_id','guest_safe_name','guest_count','checkin_date','checkout_date','matched_booking_id','status','updated_at'].some(k=>fresh.data?.[k]!==imported[k]))throw connectionScopeMismatch('Импортированная бронь изменилась до получения аренды.');
  const result = await processInboundBookingRequest({
    guestName: imported.guest_safe_name, checkInAt: imported.checkin_date, checkOutAt: imported.checkout_date,
    guestCount: imported.guest_count, propertyId: canonicalPropertyId, propertyLabel: object?.title ?? null,
    // Raw external ID remains provider identity; scoped idempotency is separate.
    bookingReference: externalBookingId, externalSourceId: externalBookingId,
    metadata: {
      channelImport: true,
      importedBookingId: imported.id,
      provider: imported.provider,
      accountId: canonicalAccountId,
      ...(options?.reservationMetadata ?? {}),
    },
  }, 'channel_manager_placeholder', {
    force: options?.force === true,
    channelManagerScope: {
      connectionId: connection.id,
      provider: text(imported.provider) || connection.provider,
      accountId: canonicalAccountId,
      propertyId: canonicalPropertyId,
    },
  });
  if(result.intakeStatus==='failed')throw Error('channel_import_intake_failed');
  if (!result.bookingId) {
    throw new Error('Booking Ops не создал бронь: нужна проверка данных.');
  }

  const { data: verified, error: verifyError } = await supabase
    .from('booking_ops_records')
    .select('id,account_id,property_id,booking_id')
    .eq('id', result.bookingId)
    .maybeSingle();
  if (verifyError) throw new Error(verifyError.message);
  if (!verified) throw new Error('Созданная бронь не найдена после intake.');

  // Never patch account_id/property_id onto a booking that already belongs to a different non-null contour.
  const verifiedAccountId = nullableText(verified.account_id);
  const verifiedPropertyId = nullableText(verified.property_id);
  if (verifiedAccountId && verifiedAccountId !== canonicalAccountId) {
    throw Object.assign(new Error('Созданная бронь принадлежит другому account контуру.'), {
      code: 'account_scope_mismatch',
    });
  }
  if (verifiedPropertyId && verifiedPropertyId !== canonicalPropertyId) {
    throw Object.assign(new Error('Созданная бронь принадлежит другому property контуру.'), {
      code: 'account_scope_mismatch',
    });
  }
  if (verifiedAccountId !== canonicalAccountId || verifiedPropertyId !== canonicalPropertyId) {
    throw Object.assign(new Error('Созданная бронь не получила canonical account/property контур.'), {
      code: 'account_scope_mismatch',
    });
  }
  if (nullableText(verified.booking_id) !== externalBookingId) {
    throw Object.assign(new Error('Созданная бронь не сохранила external booking ID.'), {
      code: 'account_scope_mismatch',
    });
  }

  const now = new Date().toISOString();
  await mutateChannelImportEntitiesForConnection(connection.id,'booking_channel_imported_bookings','update',[{id,
    ...activeImportRunPatch(connection.id),matched_booking_id:result.bookingId,match_status:'imported_to_booking_ops',matched_property_setup_id:object?.matched_property_setup_id??null,updated_at:now,
  }]);
  return { created: result.intakeStatus !== 'duplicate', duplicate: result.intakeStatus === 'duplicate', bookingId: result.bookingId, intake: result };
    });
    if(!active){const end=await supabase.rpc('booking_cm_end_manual_booking_v1',{p_scope:scope,p_token:token,p_success:true});if(end.error||end.data!==true)throw Error(end.error?.message??'channel_import_lease_lost');}
    success=true;return outcome;
  }finally{
    if(!active&&!success){try{await supabase.rpc('booking_cm_end_manual_booking_v1',{p_scope:scope,p_token:token,p_success:false});}catch{/* Lease expires independently. */}}
  }

}

export async function listChannelImportRuns(connectionId?: string, importType?: ChannelImportType): Promise<ChannelImportRun[]> {
  let query = supabase.from('booking_channel_import_runs').select('*').order('created_at', { ascending: false });
  if (connectionId) query = query.eq('connection_id', assertUuid(connectionId, 'ID подключения'));
  if (importType) query = query.eq('import_type', importType);
  const { data, error } = await query.limit(100);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map(mapRun);
}

export async function listImportedChannelObjects(connectionId?: string): Promise<Record<string, unknown>[]> {
  let query = supabase.from('booking_channel_imported_objects').select('*').order('updated_at', { ascending: false });
  if (connectionId) query = query.eq('connection_id', assertUuid(connectionId, 'ID подключения'));
  const { data, error } = await query.limit(200); if (error) throw new Error(error.message); return (data ?? []) as Record<string, unknown>[];
}

export async function listImportedChannelBookings(connectionId?: string): Promise<Record<string, unknown>[]> {
  let query = supabase.from('booking_channel_imported_bookings').select('*').order('updated_at', { ascending: false });
  if (connectionId) query = query.eq('connection_id', assertUuid(connectionId, 'ID подключения'));
  const { data, error } = await query.limit(200); if (error) throw new Error(error.message); return (data ?? []) as Record<string, unknown>[];
}

export async function listChannelCalendarSnapshots(connectionId?: string): Promise<Record<string, unknown>[]> {
  let query = supabase.from('booking_channel_calendar_snapshots').select('*').order('date', { ascending: false });
  if (connectionId) query = query.eq('connection_id', assertUuid(connectionId, 'ID подключения'));
  const { data, error } = await query.limit(500); if (error) throw new Error(error.message); return (data ?? []) as Record<string, unknown>[];
}

export async function updateChannelImportEntity(table: 'booking_channel_imported_objects' | 'booking_channel_imported_bookings', id: string, patch: Record<string, unknown>, expectedConnectionId?: string | null): Promise<void> {
  const entityId = assertUuid(id);
  const connectionId = expectedConnectionId ? assertUuid(expectedConnectionId, 'ID подключения') : null;
  let entityQuery = supabase.from(table).select('id,connection_id').eq('id', entityId);
  if (connectionId) entityQuery = entityQuery.eq('connection_id', connectionId);
  const { data: entity, error: entityError } = await entityQuery.maybeSingle();
  if (entityError) throw new Error(entityError.message);
  if (!entity) throw Object.assign(new Error('Импортированная запись не принадлежит указанному подключению.'), { code: 'account_scope_mismatch' });
  const canonicalConnectionId = text(entity.connection_id);
  await mutateChannelImportEntitiesForConnection(canonicalConnectionId,table,'update',[{...patch,id:entityId,updated_at:new Date().toISOString()}]);
}

export async function blockChannelManagerConnection(connectionId: string, reason: string, expectedScope?: ChannelManagerCanonicalScope): Promise<ChannelManagerConnection> {
  const connection = await getConnection(connectionId);
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  assertNoSecrets(reason);
  await assertChannelManagerConnectionScopeCurrent(scope);
  const { data, error } = await supabase.from('booking_channel_manager_connections').update({ status: 'blocked', access_status: 'blocked', failure_reason: text(reason).slice(0, 500), updated_at: new Date().toISOString() }).eq('id', connection.id).eq('owner_setup_id', scope.ownerSetupId).eq('property_setup_id', scope.propertySetupId).select('*').single();
  await assertChannelManagerConnectionScopeCurrent(scope);
  if (error || !data) throw new Error(error?.message ?? 'Не удалось заблокировать подключение.'); return mapConnection(data as Record<string, unknown>);
}

export async function addChannelManagerNote(
  connectionId: string,
  note: string,
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<ChannelManagerConnection> {
  const connection = await getConnection(connectionId);
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  assertNoSecrets(note);
  return updateChannelManagerConnectionWithinScope(
    connection.id,
    scope,
    (current) => {
      const notes = Array.isArray(current.metadata.notes) ? current.metadata.notes : [];
      return {
        metadata: {
          ...current.metadata,
          notes: [...notes, { text: text(note).slice(0, 1000), createdAt: new Date().toISOString() }],
        },
        updated_at: new Date().toISOString(),
      };
    },
    'Контур подключения изменился до добавления заметки.',
  );
}

export type ChannelManagerProviderOnboardingAction =
  | 'select_provider' | 'request_account_creation' | 'mark_account_created' | 'request_access'
  | 'mark_access_received' | 'mark_operator_review' | 'mark_import_ready' | 'upload_manual_snapshot'
  | 'run_reconciliation' | 'mark_pilot_activation_pending' | 'mark_connected_placeholder'
  | 'block_connection' | 'add_note';

export type ChannelManagerProviderOnboardingResult = {
  connection: ChannelManagerConnection;
  importSummary?: Record<string, number>;
  conflicts?: ChannelImportConflict[];
};

async function updateProviderOnboardingStatus(
  connectionId: string,
  status: ChannelManagerOnboardingStatus,
  metadata?: Record<string, unknown>,
  expectedScope?: ChannelManagerCanonicalScope,
): Promise<ChannelManagerConnection> {
  const connection = await getConnection(connectionId);
  const scope = expectedScope ?? await resolveChannelManagerConnectionScope(connection);
  const incomingMetadata = safeMetadata(metadata);
  await assertChannelManagerConnectionScopeCurrent(scope);
  const current = await getConnection(connection.id);
  await assertChannelManagerConnectionScopeCurrent(scope);
  const nextMetadata = { ...current.metadata, ...incomingMetadata, realApiSyncEnabled: false };
  assertConnectionMetadataKeepsScope(nextMetadata, scope);
  const now = new Date().toISOString();
  const { data, error } = await supabase.from('booking_channel_manager_connections').update({
    status,
    metadata: nextMetadata,
    failure_reason: status === 'blocked' ? current.failureReason : null,
    updated_at: now,
  })
    .eq('id', connection.id)
    .eq('owner_setup_id', scope.ownerSetupId)
    .eq('property_setup_id', scope.propertySetupId)
    .select('*')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw connectionScopeMismatch('Контур подключения изменился до обновления этапа.');
  const updated = mapConnection(data as Record<string, unknown>);
  await assertChannelManagerConnectionScopeCurrent(scope);
  return updated;
}

export async function performChannelManagerProviderOnboardingAction(input: {
  action: ChannelManagerProviderOnboardingAction;
  propertySetupId?: string;
  connectionId?: string;
  provider?: ChannelManagerProvider;
  safeAccessRef?: string | null;
  snapshot?: ManualChannelSnapshot;
  note?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
}): Promise<ChannelManagerProviderOnboardingResult> {
  assertNoSecrets(input.metadata);
  const provider = input.provider === undefined ? undefined : parseChannelManagerProvider(input.provider);
  let connection: ChannelManagerConnection;

  if (input.action === 'select_provider') {
    if (!provider) throw new Error('Выберите провайдера.');
    connection = await initializeChannelManagerConnection(input.propertySetupId ?? '', provider, input.metadata);
    const scope = await resolveChannelManagerConnectionScope(connection);
    connection = await updateProviderOnboardingStatus(
      connection.id,
      'provider_selected',
      { selectedAt: new Date().toISOString() },
      scope,
    );
    await queueChannelManagerCommunication(
      connection,
      'channel_provider_selected_notice',
      `Выбран менеджер каналов ${provider}. API-синхронизация пока не активна; доступен контролируемый этап подготовки.`,
      scope,
    );
    return { connection };
  }

  connection = await getConnection(input.connectionId ?? '');
  const scope = await resolveChannelManagerConnectionScope(connection);
  if (input.action === 'request_account_creation') {
    connection = await updateProviderOnboardingStatus(connection.id, 'account_required', { accountCreationRequestedAt: new Date().toISOString() }, scope);
    await queueChannelManagerCommunication(connection, 'internal_status_notice', 'Для продолжения нужен аккаунт выбранного менеджера каналов.', scope);
  } else if (input.action === 'mark_account_created') {
    connection = await updateProviderOnboardingStatus(connection.id, 'provider_selected', { accountCreatedAt: new Date().toISOString() }, scope);
  } else if (input.action === 'request_access') {
    if (!connection.propertySetupId) throw new Error('У подключения не указан профиль объекта.');
    connection = await requestChannelManagerAccess(connection.propertySetupId, connection.provider, input.metadata, scope);
    connection = await updateProviderOnboardingStatus(connection.id, 'access_requested', undefined, scope);
  } else if (input.action === 'mark_access_received') {
    if (!input.safeAccessRef) throw new Error('Укажите безопасную ссылку на доступ. Пароль или API-токен сюда вставлять нельзя.');
    connection = await markChannelManagerAccessReceived(connection.id, input.safeAccessRef, input.metadata, scope);
    connection = await updateProviderOnboardingStatus(connection.id, 'access_received', { accessReceivedSafelyAt: new Date().toISOString() }, scope);
  } else if (input.action === 'mark_operator_review') {
    connection = await updateProviderOnboardingStatus(connection.id, 'operator_review', { operatorReviewAt: new Date().toISOString() }, scope);
    await queueChannelManagerCommunication(connection, 'internal_status_notice', 'Подключение передано оператору на проверку.', scope);
  } else if (input.action === 'mark_import_ready') {
    connection = await updateProviderOnboardingStatus(connection.id, 'import_ready', undefined, scope);
    await queueChannelManagerCommunication(connection, 'channel_snapshot_upload_request', 'Можно загрузить безопасный snapshot объектов, броней, календаря и цен.', scope);
  } else if (input.action === 'upload_manual_snapshot') {
    const result = await registerManualChannelSnapshot(connection.id, input.snapshot ?? {}, input.metadata);
    await assertChannelManagerConnectionScopeCurrent(scope);
    connection = await updateProviderOnboardingStatus(connection.id, 'manual_snapshot_available', { snapshotImportedAt: new Date().toISOString() }, scope);
    return { connection, importSummary: result.summary, conflicts: result.conflicts };
  } else if (input.action === 'run_reconciliation') {
    await reconcileImportedObjects(connection.id);
    await reconcileImportedBookings(connection.id);
    await assertChannelManagerConnectionScopeCurrent(scope);
    const conflicts = await getChannelImportConflicts(connection.id);
    connection = await updateProviderOnboardingStatus(connection.id, 'import_ready', { reconciledAt: new Date().toISOString(), conflictCount: conflicts.length }, scope);
    return { connection, conflicts };
  } else if (input.action === 'mark_pilot_activation_pending') {
    connection = await updateProviderOnboardingStatus(connection.id, 'pilot_activation_pending', undefined, scope);
    await queueChannelManagerCommunication(connection, 'channel_pilot_activation_pending_notice', 'Подготовка завершена. API-синхронизация будет включена отдельно после настройки провайдера оператором.', scope);
  } else if (input.action === 'mark_connected_placeholder') {
    connection = await updateProviderOnboardingStatus(connection.id, 'connected_placeholder', { onboardingCompletedAt: new Date().toISOString() }, scope);
  } else if (input.action === 'block_connection') {
    await assertChannelManagerConnectionScopeCurrent(scope);
    connection = await blockChannelManagerConnection(connection.id, input.reason ?? 'Заблокировано оператором.', scope);
    await assertChannelManagerConnectionScopeCurrent(scope);
  } else if (input.action === 'add_note') {
    connection = await addChannelManagerNote(connection.id, input.note ?? '', scope);
  } else {
    throw new Error('Недопустимое действие.');
  }
  return { connection };
}
