import { randomUUID } from 'node:crypto';
import { supabase } from '@/lib/supabase';
import { getBookingOpsRecord, requireBookingOpsRecordScope } from './repository';
import { blockGate, completeGate, markGateInProgress } from './lifecycle';
import { createBookingOpsTask, updateBookingOpsTask } from './tasks';
import { durableEventId, recordProcessedBookingAuditEvent } from './lifecycle-autopilot-service';

export const CLEANING_STATUSES = ['pending', 'assigned', 'in_progress', 'completed', 'verified', 'blocked', 'cancelled'] as const;
export const LINEN_STATUSES = ['pending', 'pickup_needed', 'picked_up', 'in_laundry', 'delivered', 'verified', 'shortage', 'blocked', 'cancelled'] as const;
export const SUPPLIES_STATUSES = ['pending', 'ready', 'verified', 'missing', 'waived', 'blocked'] as const;
export const MAINTENANCE_STATUSES = ['open', 'assigned', 'in_progress', 'resolved', 'verified', 'deferred', 'cancelled'] as const;
export const PHYSICAL_DRAFT_TYPES = ['cleaning', 'linen', 'maintenance', 'operator'] as const;

export type CleaningStatus = (typeof CLEANING_STATUSES)[number];
export type LinenStatus = (typeof LINEN_STATUSES)[number];
export type SuppliesStatus = (typeof SUPPLIES_STATUSES)[number];
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];
export type PhysicalDraftType = (typeof PHYSICAL_DRAFT_TYPES)[number];
export type PhysicalBlockerKey =
  | 'cleaning_not_verified'
  | 'linen_not_verified'
  | 'critical_supplies_missing'
  | 'blocking_maintenance_open'
  | 'final_readiness_not_approved';

export type PhysicalReadinessBlocker = { key: PhysicalBlockerKey; reason: string };
export type PhysicalTask = {
  id: string;
  bookingId: string;
  propertyId: string | null;
  status: string;
  dueAt: string | null;
  assignedToName: string | null;
  assignedToPhone: string | null;
  assignedToTelegram: string | null;
  notes: string | null;
  reportPayload: Record<string, unknown>;
  blockerReason: string | null;
  waiverReason?: string | null;
  completedAt?: string | null;
  deliveredAt?: string | null;
  resolvedAt?: string | null;
  verifiedAt: string | null;
  title?: string;
  description?: string | null;
  priority?: string;
  isBlocking?: boolean;
  createdAt: string;
  updatedAt: string;
};
export type PhysicalCoordinationDraft = {
  id: string;
  bookingId: string;
  taskType: PhysicalDraftType;
  taskId: string | null;
  telegramTarget: string | null;
  messageText: string;
  status: 'draft' | 'cancelled';
  createdBy: string | null;
  createdAt: string;
};
export type PhysicalReadiness = {
  bookingId: string;
  propertyId: string | null;
  status: 'not_ready' | 'ready_for_review' | 'approved' | 'blocked';
  blockers: PhysicalReadinessBlocker[];
  operationalBlockers: PhysicalReadinessBlocker[];
  finalReady: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  cleaning: PhysicalTask | null;
  linen: PhysicalTask | null;
  supplies: PhysicalTask | null;
  maintenance: PhysicalTask[];
  drafts: PhysicalCoordinationDraft[];
  updatedAt: string;
};

type ComputeInput = {
  cleaningStatus?: string | null;
  linenStatus?: string | null;
  suppliesStatus?: string | null;
  suppliesWaiverReason?: string | null;
  maintenance?: Array<{ status: string; isBlocking: boolean; reason?: string | null }>;
  finalApproved?: boolean;
};

const CLEANING_NEXT_STATUS: Partial<Record<CleaningStatus, CleaningStatus>> = {
  pending: 'assigned', assigned: 'in_progress', in_progress: 'completed', completed: 'verified',
};

export function validateCleaningTransition(input: {
  currentStatus: string;
  nextStatus: string;
  hasExecutor: boolean;
}): void {
  const current = input.currentStatus as CleaningStatus;
  const next = input.nextStatus as CleaningStatus;
  if (current === next) {
    if (next === 'assigned' && !input.hasExecutor) throw new Error('cleaning_executor_required');
    return;
  }
  if (next === 'blocked' || next === 'cancelled') return;
  if (current === 'blocked' && (next === 'pending' || next === 'assigned')) {
    if (next === 'assigned' && !input.hasExecutor) throw new Error('cleaning_executor_required');
    return;
  }
  if (current === 'cancelled') throw new Error('cleaning_cancelled_is_terminal');
  if (CLEANING_NEXT_STATUS[current] !== next) throw new Error(`cleaning_transition_invalid:${current}:${next}`);
  if (next === 'assigned' && !input.hasExecutor) throw new Error('cleaning_executor_required');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
function text(value: unknown, max = 1000): string { return String(value ?? '').trim().slice(0, max); }
function requireUuid(value: unknown, label = 'booking_id'): string {
  const id = text(value, 64);
  if (!UUID_RE.test(id)) throw new Error(`${label}_invalid`);
  return id;
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function iso(value: unknown): string | null {
  const raw = text(value, 64);
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new Error('due_at_invalid');
  return date.toISOString();
}

export function computePhysicalReadiness(input: ComputeInput): {
  status: PhysicalReadiness['status'];
  blockers: PhysicalReadinessBlocker[];
  operationalBlockers: PhysicalReadinessBlocker[];
  finalReady: boolean;
} {
  const operationalBlockers: PhysicalReadinessBlocker[] = [];
  if (input.cleaningStatus !== 'verified') operationalBlockers.push({ key: 'cleaning_not_verified', reason: 'Уборка не проверена.' });
  if (input.linenStatus !== 'verified') operationalBlockers.push({ key: 'linen_not_verified', reason: 'Готовность белья не проверена.' });
  const suppliesClear = input.suppliesStatus === 'verified'
    || (input.suppliesStatus === 'waived' && Boolean(text(input.suppliesWaiverReason)));
  if (!suppliesClear) operationalBlockers.push({ key: 'critical_supplies_missing', reason: 'Критичные расходники не подтверждены и не отменены с причиной.' });
  const maintenanceBlocks = (input.maintenance ?? []).some((ticket) => {
    if (!ticket.isBlocking) return ticket.status === 'deferred' && !text(ticket.reason);
    if (ticket.status === 'verified' || ticket.status === 'cancelled') return false;
    return !(ticket.status === 'deferred' && Boolean(text(ticket.reason)));
  });
  if (maintenanceBlocks) operationalBlockers.push({ key: 'blocking_maintenance_open', reason: 'Есть блокирующая или неподтверждённая задача ремонта.' });
  const blockers = [...operationalBlockers];
  if (!input.finalApproved) blockers.push({ key: 'final_readiness_not_approved', reason: 'Финальная готовность не подтверждена оператором.' });
  const finalReady = blockers.length === 0;
  return {
    operationalBlockers,
    blockers,
    finalReady,
    status: finalReady ? 'approved' : operationalBlockers.length ? 'blocked' : 'ready_for_review',
  };
}

export function canReleaseCheckInInstructions(input: {
  legalReady: boolean;
  physical: Pick<ReturnType<typeof computePhysicalReadiness>, 'finalReady' | 'blockers'>;
}): { allowed: boolean; blockerKeys: string[] } {
  return {
    allowed: input.legalReady && input.physical.finalReady,
    blockerKeys: [
      ...(input.legalReady ? [] : ['legal_readiness_not_complete']),
      ...input.physical.blockers.map((item) => item.key),
    ],
  };
}

export function physicalReadinessClosureDecision(
  computed: Pick<ReturnType<typeof computePhysicalReadiness>, 'status' | 'operationalBlockers' | 'finalReady'>,
  wasApproved: boolean,
): { gateStatus: 'blocked' | 'in_progress' | 'completed'; readinessTask: 'none' | 'open' | 'complete'; invalidated: boolean } {
  return {
    gateStatus: computed.operationalBlockers.length ? 'blocked' : computed.finalReady ? 'completed' : 'in_progress',
    readinessTask: computed.finalReady ? 'complete' : wasApproved || computed.status === 'ready_for_review' ? 'open' : 'none',
    invalidated: wasApproved && !computed.finalReady,
  };
}

export function assertPhysicalApprovalAllowed(operationalBlockers: PhysicalReadinessBlocker[]): void {
  if (operationalBlockers.length) throw new Error(`physical_blockers_exist:${operationalBlockers.map((item) => item.key).join(',')}`);
}

export function buildPhysicalCoordinationDraftText(input: {
  taskType: PhysicalDraftType;
  property: string;
  bookingDates: string;
  deadline: string;
  instructions?: string;
  confirmationNeeded?: string;
}): string {
  const labels: Record<PhysicalDraftType, string> = { cleaning: 'уборка', linen: 'бельё и прачечная', maintenance: 'ремонт', operator: 'ручная эскалация оператору' };
  return [
    `Задача: ${labels[input.taskType]}.`, `Объект: ${input.property}.`, `Бронь: ${input.bookingDates}.`,
    `Срок: ${input.deadline}.`, `Инструкции: ${text(input.instructions) || 'выполнить задачу и сообщить о результате'}.`,
    `Подтверждение: ${text(input.confirmationNeeded) || 'нужны фото или короткий отчёт'}.`,
    'Это черновик. Отправка выполняется только вручную после проверки оператором.',
  ].join('\n');
}

function mapTask(row: Record<string, unknown>): PhysicalTask {
  return {
    id: String(row.id), bookingId: String(row.booking_id), propertyId: text(row.property_id) || null,
    status: text(row.status), dueAt: text(row.due_at) || null,
    assignedToName: text(row.assigned_to_name) || null, assignedToPhone: text(row.assigned_to_phone) || null,
    assignedToTelegram: text(row.assigned_to_telegram) || null, notes: text(row.notes) || null,
    reportPayload: object(row.report_payload), blockerReason: text(row.blocker_reason) || null,
    waiverReason: text(row.waiver_reason) || null, completedAt: text(row.completed_at) || null,
    deliveredAt: text(row.delivered_at) || null, resolvedAt: text(row.resolved_at) || null,
    verifiedAt: text(row.verified_at) || null, title: text(row.title), description: text(row.description) || null,
    priority: text(row.priority), isBlocking: Boolean(row.is_blocking),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}
function mapDraft(row: Record<string, unknown>): PhysicalCoordinationDraft {
  return {
    id: String(row.id), bookingId: String(row.booking_id), taskType: row.task_type as PhysicalDraftType,
    taskId: text(row.task_id) || null, telegramTarget: text(row.telegram_target) || null,
    messageText: String(row.message_text), status: row.status as 'draft' | 'cancelled',
    createdBy: text(row.created_by) || null, createdAt: String(row.created_at),
  };
}
type ExpectedScope = { accountId: string; propertyId: string };

async function requireRecord(bookingId: unknown, expectedScope?: ExpectedScope) {
  const id = requireUuid(bookingId);
  const record = expectedScope
    ? await requireBookingOpsRecordScope(id, expectedScope)
    : await getBookingOpsRecord(id);
  if (!record) throw new Error('booking_not_found');
  return record;
}
export async function requirePhysicalReadinessBookingAccount(bookingId: unknown, accountId: unknown): Promise<void> {
  const id = requireUuid(bookingId);
  const account = text(accountId, 200);
  if (!account || account === 'legacy') throw new Error('booking_account_missing');
  const { data, error } = await supabase.from('booking_ops_records').select('id').eq('id', id).eq('account_id', account).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('booking_account_mismatch');
}
async function singleton(table: string, bookingId: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase.from(table).select('*').eq('booking_id', bookingId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Record<string, unknown> | null;
}
async function list(table: string, bookingId: string): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabase.from(table).select('*').eq('booking_id', bookingId).order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Record<string, unknown>[];
}

type PhysicalReadRows = {
  cleaningRow: Record<string, unknown> | null;
  linenRow: Record<string, unknown> | null;
  suppliesRow: Record<string, unknown> | null;
  maintenanceRows: Record<string, unknown>[];
  readinessRow: Record<string, unknown> | null;
  draftRows: Record<string, unknown>[];
};

async function readPhysicalRows(bookingId: string): Promise<PhysicalReadRows> {
  const [cleaningRow, linenRow, suppliesRow, maintenanceRows, readinessRow, draftRows] = await Promise.all([
    singleton('booking_cleaning_tasks', bookingId),
    singleton('booking_linen_tasks', bookingId),
    singleton('booking_supplies_tasks', bookingId),
    list('booking_maintenance_tickets', bookingId),
    singleton('booking_physical_readiness', bookingId),
    list('booking_physical_coordination_drafts', bookingId),
  ]);
  return { cleaningRow, linenRow, suppliesRow, maintenanceRows, readinessRow, draftRows };
}

function oldestPhysicalObservedAt(rows: PhysicalReadRows): string {
  const values = [
    rows.readinessRow?.updated_at,
    rows.cleaningRow?.updated_at,
    rows.linenRow?.updated_at,
    rows.suppliesRow?.updated_at,
    ...rows.maintenanceRows.map((row) => row.updated_at),
  ].map((value) => text(value, 64)).filter(Boolean);
  const valid = values.filter((value) => Number.isFinite(Date.parse(value)));
  if (!valid.length || valid.length !== values.length) return new Date(0).toISOString();
  return valid.sort((a, b) => Date.parse(a) - Date.parse(b))[0]!;
}

function physicalOperationalInput(rows: PhysicalReadRows): ComputeInput {
  return {
    cleaningStatus: text(rows.cleaningRow?.status),
    linenStatus: text(rows.linenRow?.status),
    suppliesStatus: text(rows.suppliesRow?.status),
    suppliesWaiverReason: text(rows.suppliesRow?.waiver_reason),
    maintenance: rows.maintenanceRows.map((row) => ({
      status: text(row.status),
      isBlocking: Boolean(row.is_blocking),
      reason: text(row.blocker_reason) || text(row.notes),
    })),
  };
}

function buildPhysicalReadSnapshot(
  record: Awaited<ReturnType<typeof requireRecord>>,
  rows: PhysicalReadRows,
): PhysicalReadiness | null {
  if (!rows.readinessRow) return null;
  const operationalInput = physicalOperationalInput(rows);
  const beforeApproval = computePhysicalReadiness({ ...operationalInput, finalApproved: false });
  const approvalStillValid = beforeApproval.operationalBlockers.length === 0 && Boolean(rows.readinessRow.approved_at);
  const computed = computePhysicalReadiness({ ...operationalInput, finalApproved: approvalStillValid });
  return {
    bookingId: record.id,
    propertyId: record.propertyId ?? null,
    status: computed.status,
    blockers: computed.blockers,
    operationalBlockers: computed.operationalBlockers,
    finalReady: computed.finalReady,
    approvedAt: approvalStillValid ? text(rows.readinessRow.approved_at) || null : null,
    approvedBy: approvalStillValid ? text(rows.readinessRow.approved_by) || null : null,
    cleaning: rows.cleaningRow ? mapTask(rows.cleaningRow) : null,
    linen: rows.linenRow ? mapTask(rows.linenRow) : null,
    supplies: rows.suppliesRow ? mapTask(rows.suppliesRow) : null,
    maintenance: rows.maintenanceRows.map(mapTask),
    drafts: rows.draftRows.map(mapDraft),
    updatedAt: oldestPhysicalObservedAt(rows),
  };
}

export async function readPhysicalReadiness(bookingId: string, expectedScope?: ExpectedScope): Promise<PhysicalReadiness | null> {
  const record = await requireRecord(bookingId, expectedScope);
  return buildPhysicalReadSnapshot(record, await readPhysicalRows(record.id));
}

async function recordPhysicalEvent(input: { bookingId: string; propertyId: string | null; type: string; key: string; payload: Record<string, unknown>; expectedScope?: ExpectedScope }) {
  if (input.expectedScope) await requireBookingOpsRecordScope(input.bookingId, input.expectedScope);
  return recordProcessedBookingAuditEvent({
    id: durableEventId('physical_readiness', input.bookingId, input.type, input.key),
    bookingId: input.bookingId, objectId: input.propertyId, type: input.type, actorType: 'system',
    source: 'physical_readiness', correlationId: durableEventId('physical_readiness', input.bookingId), payload: input.payload,
  });
}

async function syncReadinessOperatorTask(record: Awaited<ReturnType<typeof requireRecord>>, finalReady: boolean, shouldEnsureOpen: boolean, expectedScope?: ExpectedScope) {
  const { data, error } = await supabase.from('booking_ops_tasks').select('*')
    .eq('booking_ops_record_id', record.id)
    .in('task_type', ['unit_ready_for_next_guest', 'unit_ready_confirmation'])
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  const tasks = (data ?? []) as Array<{ id: string; status: string }>;
  if (finalReady) {
    if (tasks.some((task) => task.status === 'completed')) return;
    let task = tasks.find((item) => ['open', 'in_progress', 'blocked'].includes(item.status));
    if (!task) {
      const created = await createBookingOpsTask({ bookingOpsRecordId: record.id, bookingId: record.bookingId,
        taskType: 'unit_ready_confirmation', title: 'Подтвердить готовность объекта', priority: 'normal', source: 'system',
        metadata: { source: 'physical_readiness', noExternalSend: true } }, { expectedScope });
      if (!created.ok) throw new Error(created.error);
      task = created.task;
    }
    const completed = await updateBookingOpsTask(record.id, task.id, { status: 'completed' }, { expectedScope });
    if (!completed.ok) throw new Error(completed.error);
  } else if (shouldEnsureOpen && !tasks.some((task) => ['open', 'in_progress', 'blocked'].includes(task.status))) {
    const created = await createBookingOpsTask({ bookingOpsRecordId: record.id, bookingId: record.bookingId,
      taskType: 'unit_ready_confirmation', title: 'Проверить готовность объекта', priority: 'normal', source: 'system',
      metadata: { source: 'physical_readiness', noExternalSend: true } }, { expectedScope });
    if (!created.ok) throw new Error(created.error);
  }
}

async function syncPhysicalReadinessClosure(input: {
  record: Awaited<ReturnType<typeof requireRecord>>;
  previousStatus: string;
  previousApprovedAt: string | null;
  computed: ReturnType<typeof computePhysicalReadiness>;
  expectedScope?: ExpectedScope;
}) {
  const metadata = { source: 'physical_readiness', blockerKeys: input.computed.operationalBlockers.map((item) => item.key) };
  const wasApproved = Boolean(input.previousApprovedAt);
  const decision = physicalReadinessClosureDecision(input.computed, wasApproved);
  await syncReadinessOperatorTask(input.record, input.computed.finalReady, decision.readinessTask === 'open', input.expectedScope);
  if (decision.gateStatus === 'blocked') {
    if (input.expectedScope) await requireBookingOpsRecordScope(input.record.id, input.expectedScope);
    await blockGate(input.record.id, 'property_ready', input.computed.operationalBlockers.map((item) => item.key).join(','), metadata, input.expectedScope);
  } else if (decision.gateStatus === 'completed') {
    if (input.expectedScope) await requireBookingOpsRecordScope(input.record.id, input.expectedScope);
    await completeGate(input.record.id, 'property_ready', metadata, input.expectedScope);
  } else {
    if (input.expectedScope) await requireBookingOpsRecordScope(input.record.id, input.expectedScope);
    await markGateInProgress(input.record.id, 'property_ready', metadata, input.expectedScope);
  }
  if (input.computed.status === 'ready_for_review' && input.previousStatus !== 'ready_for_review') {
    await recordPhysicalEvent({ expectedScope: input.expectedScope, bookingId: input.record.id, propertyId: input.record.propertyId ?? null,
      type: 'property_ready_for_review', key: input.previousStatus,
      payload: { bookingId: input.record.id, propertyId: input.record.propertyId, finalReady: false } });
  }
  if (decision.invalidated) {
    await recordPhysicalEvent({ expectedScope: input.expectedScope, bookingId: input.record.id, propertyId: input.record.propertyId ?? null,
      type: 'property_readiness_invalidated', key: input.previousApprovedAt ?? '',
      payload: { bookingId: input.record.id, propertyId: input.record.propertyId, blockerKeys: metadata.blockerKeys } });
  }
}

export async function ensurePhysicalTasks(bookingId: string, expectedScope?: ExpectedScope): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  const now = new Date().toISOString();
  const dueAt = record.checkInAt ? new Date(record.checkInAt).toISOString() : null;
  const rows = [
    ['booking_cleaning_tasks', { id: randomUUID(), booking_id: record.id, property_id: record.propertyId, status: 'pending', due_at: dueAt, report_payload: {}, created_at: now, updated_at: now }],
    ['booking_linen_tasks', { id: randomUUID(), booking_id: record.id, property_id: record.propertyId, status: 'pending', due_at: dueAt, report_payload: {}, created_at: now, updated_at: now }],
    ['booking_supplies_tasks', { id: randomUUID(), booking_id: record.id, property_id: record.propertyId, status: 'pending', due_at: dueAt, critical_items: ['туалетная бумага', 'мыло', 'полотенца', 'базовые принадлежности'], report_payload: {}, created_at: now, updated_at: now }],
  ] as const;
  for (const [table, row] of rows) {
    if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
    const { error } = await supabase.from(table).upsert(row, { onConflict: 'booking_id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  const existing = await singleton('booking_physical_readiness', record.id);
  if (!existing) {
    if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
    const { error } = await supabase.from('booking_physical_readiness').insert({
      id: randomUUID(), booking_id: record.id, property_id: record.propertyId, status: 'not_ready',
      blockers: [], final_ready: false, metadata: {}, created_at: now, updated_at: now,
    });
    if (error) throw new Error(error.message);
  }
  return recomputePhysicalReadiness(record.id, expectedScope);
}

export async function recomputePhysicalReadiness(bookingId: string, expectedScope?: ExpectedScope): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  const rows = await readPhysicalRows(record.id);
  const { cleaningRow, linenRow, suppliesRow, maintenanceRows, readinessRow, draftRows } = rows;
  const operationalInput = physicalOperationalInput(rows);
  const beforeApproval = computePhysicalReadiness({ ...operationalInput, finalApproved: false });
  const approvalStillValid = beforeApproval.operationalBlockers.length === 0 && Boolean(readinessRow?.approved_at);
  const computed = computePhysicalReadiness({ ...operationalInput, finalApproved: approvalStillValid });
  const now = new Date().toISOString();
  const payload = {
    id: readinessRow?.id ?? randomUUID(), booking_id: record.id, property_id: record.propertyId,
    status: computed.status, blockers: computed.blockers, final_ready: computed.finalReady,
    approved_at: approvalStillValid ? readinessRow?.approved_at : null,
    approved_by: approvalStillValid ? readinessRow?.approved_by : null,
    metadata: object(readinessRow?.metadata), created_at: readinessRow?.created_at ?? now, updated_at: now,
  };
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const { data, error } = await supabase.from('booking_physical_readiness').upsert(payload, { onConflict: 'booking_id' }).select('*').single();
  if (error || !data) throw new Error(error?.message ?? 'physical_readiness_update_failed');
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  await syncPhysicalReadinessClosure({
    record, expectedScope, previousStatus: text(readinessRow?.status) || 'not_ready',
    previousApprovedAt: text(readinessRow?.approved_at) || null, computed,
  });
  return {
    bookingId: record.id, propertyId: record.propertyId ?? null, status: computed.status,
    blockers: computed.blockers, operationalBlockers: computed.operationalBlockers, finalReady: computed.finalReady,
    approvedAt: text(data.approved_at) || null, approvedBy: text(data.approved_by) || null,
    cleaning: cleaningRow ? mapTask(cleaningRow) : null, linen: linenRow ? mapTask(linenRow) : null,
    supplies: suppliesRow ? mapTask(suppliesRow) : null, maintenance: maintenanceRows.map(mapTask),
    drafts: draftRows.map(mapDraft), updatedAt: String(data.updated_at),
  };
}

async function updateSingletonTask(table: string, bookingId: string, statuses: readonly string[], body: Record<string, unknown>, expectedScope?: ExpectedScope): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  const status = text(body.status, 40);
  if (!statuses.includes(status)) throw new Error('status_invalid');
  const current = await singleton(table, record.id);
  if (!current) throw new Error('physical_tasks_not_initialized');
  if (table === 'booking_cleaning_tasks') {
    const hasExecutor = Boolean(
      text(body.assignedToName ?? body.assigned_to_name) || text(current.assigned_to_name)
      || text(body.assignedToPhone ?? body.assigned_to_phone) || text(current.assigned_to_phone)
      || text(body.assignedToTelegram ?? body.assigned_to_telegram) || text(current.assigned_to_telegram),
    );
    validateCleaningTransition({ currentStatus: text(current.status), nextStatus: status, hasExecutor });
    if (status === current.status) return recomputePhysicalReadiness(record.id, expectedScope);
  }
  if (table === 'booking_linen_tasks' && status === 'verified' && current.status !== 'delivered' && current.status !== 'verified') throw new Error('linen_must_be_delivered_first');
  if (table === 'booking_supplies_tasks' && status === 'waived' && !text(body.waiverReason ?? body.waiver_reason)) throw new Error('waiver_reason_required');
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    status, due_at: body.dueAt !== undefined || body.due_at !== undefined ? iso(body.dueAt ?? body.due_at) : current.due_at,
    notes: text(body.notes) || current.notes || null, blocker_reason: text(body.blockerReason ?? body.blocker_reason) || null,
    report_payload: Object.keys(object(body.reportPayload ?? body.report_payload)).length ? object(body.reportPayload ?? body.report_payload) : object(current.report_payload),
    updated_at: now,
  };
  if (table !== 'booking_supplies_tasks') {
    patch.assigned_to_name = text(body.assignedToName ?? body.assigned_to_name) || current.assigned_to_name || null;
    patch.assigned_to_phone = text(body.assignedToPhone ?? body.assigned_to_phone) || current.assigned_to_phone || null;
    patch.assigned_to_telegram = text(body.assignedToTelegram ?? body.assigned_to_telegram) || current.assigned_to_telegram || null;
  }
  if (table === 'booking_cleaning_tasks') { patch.completed_at = status === 'completed' || status === 'verified' ? current.completed_at ?? now : current.completed_at; patch.verified_at = status === 'verified' ? current.verified_at ?? now : current.verified_at; }
  if (table === 'booking_linen_tasks') { patch.delivered_at = status === 'delivered' || status === 'verified' ? current.delivered_at ?? now : current.delivered_at; patch.verified_at = status === 'verified' ? now : null; }
  if (table === 'booking_supplies_tasks') { patch.waiver_reason = status === 'waived' ? text(body.waiverReason ?? body.waiver_reason) : null; patch.verified_at = status === 'verified' ? now : null; }
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const { error } = await supabase.from(table).update(patch).eq('booking_id', record.id);
  if (error) throw new Error(error.message);
  const readiness = await recomputePhysicalReadiness(record.id, expectedScope);
  if (table === 'booking_cleaning_tasks') {
    const eventTypes: Partial<Record<CleaningStatus, string>> = {
      assigned: 'cleaner_assigned', in_progress: 'cleaning_started', completed: 'cleaning_completed', verified: 'cleaning_verified',
    };
    const eventType = eventTypes[status as CleaningStatus];
    if (eventType) await recordPhysicalEvent({ expectedScope, bookingId: record.id, propertyId: record.propertyId ?? null,
      type: eventType, key: `${current.id}:${current.status}:${status}`,
      payload: { bookingId: record.id, propertyId: record.propertyId, cleaningTaskId: String(current.id), status } });
  }
  return readiness;
}

export const updateCleaningTask = (bookingId: string, body: Record<string, unknown>, expectedScope?: ExpectedScope) => updateSingletonTask('booking_cleaning_tasks', bookingId, CLEANING_STATUSES, body, expectedScope);
export const updateLinenTask = (bookingId: string, body: Record<string, unknown>, expectedScope?: ExpectedScope) => updateSingletonTask('booking_linen_tasks', bookingId, LINEN_STATUSES, body, expectedScope);
export const updateSuppliesTask = (bookingId: string, body: Record<string, unknown>, expectedScope?: ExpectedScope) => updateSingletonTask('booking_supplies_tasks', bookingId, SUPPLIES_STATUSES, body, expectedScope);

export async function createMaintenanceTicket(bookingId: string, body: Record<string, unknown>, expectedScope?: ExpectedScope): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  const title = text(body.title, 200);
  if (!title) throw new Error('maintenance_title_required');
  const now = new Date().toISOString();
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const createdTicketId = randomUUID();
  const { error } = await supabase.from('booking_maintenance_tickets').insert({
    id: createdTicketId, booking_id: record.id, property_id: record.propertyId, title,
    description: text(body.description) || null, priority: ['low', 'normal', 'high', 'critical'].includes(text(body.priority)) ? text(body.priority) : 'normal',
    is_blocking: Boolean(body.isBlocking ?? body.is_blocking), status: 'open',
    assigned_to_name: text(body.assignedToName) || null, assigned_to_phone: text(body.assignedToPhone) || null,
    assigned_to_telegram: text(body.assignedToTelegram) || null, due_at: iso(body.dueAt ?? body.due_at),
    notes: text(body.notes) || null, report_payload: object(body.reportPayload), blocker_reason: text(body.blockerReason) || null,
    created_at: now, updated_at: now,
  });
  if (error) throw new Error(error.message);
  return Object.assign(await recomputePhysicalReadiness(record.id, expectedScope), { createdTicketId });
}

export async function updateMaintenanceTicket(bookingId: string, body: Record<string, unknown>, expectedScope?: ExpectedScope): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  const ticketId = requireUuid(body.ticketId ?? body.ticket_id, 'ticket_id');
  const status = text(body.status, 40);
  if (!(MAINTENANCE_STATUSES as readonly string[]).includes(status)) throw new Error('status_invalid');
  const { data: current, error: findError } = await supabase.from('booking_maintenance_tickets').select('*').eq('id', ticketId).eq('booking_id', record.id).maybeSingle();
  if (findError) throw new Error(findError.message);
  if (!current) throw new Error('maintenance_ticket_not_found');
  if (status === 'verified' && current.status !== 'resolved' && current.status !== 'verified') throw new Error('maintenance_must_be_resolved_first');
  const reason = text(body.blockerReason ?? body.reason ?? body.notes) || text(current.blocker_reason) || text(current.notes);
  if (status === 'deferred' && !reason) throw new Error('deferred_reason_required');
  const now = new Date().toISOString();
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const { error } = await supabase.from('booking_maintenance_tickets').update({
    status, is_blocking: body.isBlocking === undefined ? current.is_blocking : Boolean(body.isBlocking),
    blocker_reason: reason || null, notes: text(body.notes) || current.notes || null,
    report_payload: Object.keys(object(body.reportPayload)).length ? object(body.reportPayload) : object(current.report_payload),
    resolved_at: status === 'resolved' || status === 'verified' ? current.resolved_at ?? now : current.resolved_at,
    verified_at: status === 'verified' ? now : null, updated_at: now,
  }).eq('id', ticketId).eq('booking_id', record.id);
  if (error) throw new Error(error.message);
  return recomputePhysicalReadiness(record.id, expectedScope);
}

export async function createPhysicalCoordinationDraft(bookingId: string, body: Record<string, unknown>, expectedScope?: ExpectedScope): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  const taskType = text(body.taskType ?? body.task_type) as PhysicalDraftType;
  if (!(PHYSICAL_DRAFT_TYPES as readonly string[]).includes(taskType)) throw new Error('draft_type_invalid');
  const taskId = text(body.taskId ?? body.task_id);
  if (taskId && !UUID_RE.test(taskId)) throw new Error('task_id_invalid');
  const deadline = text(body.deadline) || (record.checkInAt ? new Date(record.checkInAt).toLocaleString('ru-RU') : 'не указан');
  const messageText = text(body.messageText ?? body.message_text, 4000) || buildPhysicalCoordinationDraftText({
    taskType,
    property: record.propertyLabel ?? record.propertyId ?? 'не указан',
    bookingDates: `${record.checkInAt ? new Date(record.checkInAt).toLocaleDateString('ru-RU') : 'дата заезда не указана'} — ${record.checkOutAt ? new Date(record.checkOutAt).toLocaleDateString('ru-RU') : 'дата выезда не указана'}`,
    deadline,
    instructions: text(body.instructions),
    confirmationNeeded: text(body.confirmationNeeded),
  });
  const now = new Date().toISOString();
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const { error } = await supabase.from('booking_physical_coordination_drafts').insert({
    id: randomUUID(), booking_id: record.id, task_type: taskType, task_id: taskId || null,
    telegram_target: text(body.telegramTarget ?? body.telegram_target) || null, message_text: messageText,
    status: 'draft', created_by: text(body.createdBy ?? body.created_by) || null,
    metadata: { draftOnly: true, noExternalSend: true }, created_at: now, updated_at: now,
  });
  if (error) throw new Error(error.message);
  return recomputePhysicalReadiness(record.id, expectedScope);
}

export async function approveFinalPhysicalReadiness(
  bookingId: string, approvedBy: unknown, expectedScope?: ExpectedScope, taskKey?: unknown,
): Promise<PhysicalReadiness> {
  const record = await requireRecord(bookingId, expectedScope);
  if (!expectedScope || !expectedScope.accountId || !expectedScope.propertyId) throw new Error('booking_scope_mismatch');
  const operator = text(approvedBy, 200);
  if (!operator) throw new Error('approved_by_required');
  if (typeof taskKey !== 'string' || !taskKey.trim() || taskKey.length > 300) throw new Error('approval_conflict');
  const eventId = durableEventId('physical_readiness', record.id, 'final_approval', '', '', taskKey);
  await requireBookingOpsRecordScope(record.id, expectedScope);
  const {data, error} = await supabase.rpc('booking_final_approval_v1', {
    p_booking:record.id, p_account:expectedScope.accountId, p_property:expectedScope.propertyId,
    p_actor:operator, p_task:taskKey, p_event:eventId, p_ready:durableEventId(eventId, 'property.ready'),
    p_audit:durableEventId('physical_readiness',record.id,'final_property_readiness_approved',eventId),
  });
  if (error) {
    if (['PT409','23505','P0002','40001','40P01','55P03'].includes(error.code)) throw new Error('approval_conflict');
    if (error.code === '42501') throw new Error('booking_scope_mismatch');
    throw new Error('approval_unconfirmed');
  }
  if (data?.ok !== true || data.eventId !== eventId || data.taskKey !== taskKey || !data.approvedAt) throw new Error('approval_unconfirmed');
  // Ancillary operator work follows the single commit. Never replay a possibly committed RPC.
  await requireBookingOpsRecordScope(record.id, expectedScope);
  const readiness = await readPhysicalReadiness(record.id, expectedScope);
  if (!readiness?.finalReady || !readiness.approvedAt || Date.parse(readiness.approvedAt)!==Date.parse(data.approvedAt)) {
    throw new Error('approval_conflict');
  }
  await syncPhysicalReadinessClosure({record,expectedScope,previousStatus:'ready_for_review',previousApprovedAt:null,computed:readiness});
  const { recomputeBookingCheckinReadiness } = await import('./pre-checkin-control-center');
  await requireBookingOpsRecordScope(record.id, expectedScope);
  await recomputeBookingCheckinReadiness(record.id, { expectedScope });
  return readiness;
}

export async function getPhysicalReadiness(bookingId: string, expectedScope?: ExpectedScope): Promise<PhysicalReadiness | null> {
  return readPhysicalReadiness(bookingId, expectedScope);
}
