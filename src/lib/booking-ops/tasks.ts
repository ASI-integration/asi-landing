import { requireImportStep } from './channel-import-transaction-access';
import { fetchTelegramDraftStatusesForRecord } from './readiness-server';
import { randomUUID } from 'node:crypto';
import { requireBookingOpsRecordScope } from './repository';
import { supabase } from '@/lib/supabase';
import { planBookingOpsPreparation } from './automation-engine';
import { syncBookingOpsCommunications } from './communication-orchestrator';
import { computeBookingReadiness } from './readiness';
import { recordBookingOpsEvent, recordBookingOpsReadinessEvent } from './events';
import { computePropertyReadinessGate } from './readiness-gate';
import { syncLifecycleFromTask } from './lifecycle';
import { syncBookingOpsTasksForReadiness } from './task-sync';
import {
  BOOKING_OPS_OPEN_TASK_STATUSES,
  BOOKING_OPS_TASK_TYPE_LABELS_RU,
  normalizeBookingOpsTaskPriority,
  normalizeBookingOpsTaskSource,
  normalizeBookingOpsTaskStatus,
  normalizeBookingOpsTaskType,
  type BookingOpsTask,
  type BookingOpsTaskPlanItem,
  type BookingOpsTaskSource,
  type BookingOpsTaskStatus,
  type BookingOpsTaskType,
  type CreateBookingOpsTaskInput,
  type UpdateBookingOpsTaskInput,
} from './task-types';
import type { BookingOpsRecord, BookingOpsUnitReadinessStatus } from './types';
import { BOOKING_OPS_UNIT_READINESS_STATUS_LABELS_RU } from './types';

type ExpectedScope = { accountId: string; propertyId: string };

type BookingOpsTaskRow = {
  id: string;
  booking_ops_record_id: string;
  booking_id: string | null;
  task_type: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  source: string;
  due_at: string | null;
  completed_at: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
};

function nowIso(): string {
  return new Date().toISOString();
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function mapRow(row: BookingOpsTaskRow): BookingOpsTask {
  return {
    id: row.id,
    bookingOpsRecordId: row.booking_ops_record_id,
    bookingId: text(row.booking_id) || null,
    taskType: row.task_type as BookingOpsTaskType,
    title: row.title,
    description: text(row.description) || null,
    status: row.status as BookingOpsTaskStatus,
    priority: row.priority as BookingOpsTask['priority'],
    source: row.source as BookingOpsTaskSource,
    dueAt: row.due_at,
    completedAt: row.completed_at,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listBookingOpsTasksForRecord(
  bookingOpsRecordId: string,
  options?: { expectedScope?: ExpectedScope },
): Promise<{ ok: true; tasks: BookingOpsTask[] } | { ok: false; error: string }> {
  const recordId = text(bookingOpsRecordId);
  if (!recordId) return { ok: false, error: 'id_required' };
  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);

  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .select('*')
    .eq('booking_ops_record_id', recordId)
    .order('updated_at', { ascending: false });

  if (error) return { ok: false, error: error.message };
  return { ok: true, tasks: ((data ?? []) as BookingOpsTaskRow[]).map(mapRow) };
}

async function findOpenTaskByType(
  bookingOpsRecordId: string,
  taskType: BookingOpsTaskType,
): Promise<BookingOpsTask | null> {
  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .select('*')
    .eq('booking_ops_record_id', bookingOpsRecordId)
    .eq('task_type', taskType)
    .in('status', BOOKING_OPS_OPEN_TASK_STATUSES)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return mapRow(data as BookingOpsTaskRow);
}

async function findLatestTaskByType(
  bookingOpsRecordId: string,
  taskType: BookingOpsTaskType,
): Promise<BookingOpsTask | null> {
  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .select('*')
    .eq('booking_ops_record_id', bookingOpsRecordId)
    .eq('task_type', taskType)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return mapRow(data as BookingOpsTaskRow);
}

export async function createBookingOpsTask(
  input: CreateBookingOpsTaskInput,
  options?: { expectedScope?: ExpectedScope },
): Promise<{ ok: true; task: BookingOpsTask; created: boolean } | { ok: false; error: string }> {
  const recordId = text(input.bookingOpsRecordId);
  const taskType = input.taskType;
  if (!recordId) return { ok: false, error: 'id_required' };

  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
  const existing = await findOpenTaskByType(recordId, taskType);
  const canonicalRecord = options?.expectedScope
    ? await requireBookingOpsRecordScope(recordId, options.expectedScope)
    : null;
  if (existing) {
    if (canonicalRecord && existing.bookingId !== canonicalRecord.bookingId) {
      return { ok: false, error: 'task_booking_scope_mismatch' };
    }
    return { ok: true, task: existing, created: false };
  }

  const now = nowIso();
  const id = randomUUID();
  const writeRecord = options?.expectedScope
    ? await requireBookingOpsRecordScope(recordId, options.expectedScope)
    : null;
  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .insert({
      id,
      booking_ops_record_id: recordId,
      booking_id: writeRecord ? writeRecord.bookingId : text(input.bookingId) || null,
      task_type: taskType,
      title: input.title,
      description: input.description ?? null,
      status: 'open',
      priority: input.priority ?? 'normal',
      source: input.source ?? 'manual',
      due_at: input.dueAt ?? null,
      metadata: input.metadata ?? {},
      created_at: now,
      updated_at: now,
    })
    .select('*')
    .single();

  if (error || !data) return { ok: false, error: error?.message ?? 'task_create_failed' };
  const task = mapRow(data as BookingOpsTaskRow);
  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
  await recordBookingOpsEvent({
    bookingOpsRecordId: recordId,
    eventType: 'operational_task_created',
    title: 'Создана операционная задача',
    description: BOOKING_OPS_TASK_TYPE_LABELS_RU[task.taskType],
    actorType: task.source === 'readiness_gate' ? 'readiness_gate' : 'admin',
    metadata: {
      taskId: task.id,
      taskType: task.taskType,
      taskStatus: task.status,
      priority: task.priority,
      source: task.source,
    },
    dedupeKey: `task-created:${task.id}`,
  });
  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
  await syncLifecycleFromTask(task, options?.expectedScope);
  return { ok: true, task, created: true };
}

export async function getBookingOpsTask(
  bookingOpsRecordId: string,
  taskId: string,
): Promise<{ ok: true; task: BookingOpsTask } | { ok: false; error: string }> {
  const recordId = text(bookingOpsRecordId);
  const id = text(taskId);
  if (!recordId || !id) return { ok: false, error: 'id_required' };

  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .select('*')
    .eq('id', id)
    .eq('booking_ops_record_id', recordId)
    .maybeSingle();

  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: 'not_found' };
  return { ok: true, task: mapRow(data as BookingOpsTaskRow) };
}

export async function updateBookingOpsTask(
  bookingOpsRecordId: string,
  taskId: string,
  input: UpdateBookingOpsTaskInput,
  options?: { expectedScope?: ExpectedScope },
): Promise<{ ok: true; task: BookingOpsTask } | { ok: false; error: string }> {
  const recordId = text(bookingOpsRecordId);
  const id = text(taskId);
  if (!recordId || !id) return { ok: false, error: 'id_required' };

  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
  const previousResult = await getBookingOpsTask(recordId, id);
  if (!previousResult.ok) return previousResult;

  const patch: Record<string, unknown> = { updated_at: nowIso() };

  if (input.status !== undefined) {
    const status = normalizeBookingOpsTaskStatus(input.status);
    if (!status) return { ok: false, error: 'invalid_status' };
    patch.status = status;
    if (status === 'completed') {
      patch.completed_at = nowIso();
    } else if (status === 'open' || status === 'in_progress' || status === 'blocked') {
      patch.completed_at = null;
    }
  }
  if (input.priority !== undefined) {
    const priority = normalizeBookingOpsTaskPriority(input.priority);
    if (!priority) return { ok: false, error: 'invalid_priority' };
    patch.priority = priority;
  }
  if (input.description !== undefined) {
    patch.description = text(input.description) || null;
  }

  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .update(patch)
    .eq('id', id)
    .eq('booking_ops_record_id', recordId)
    .select('*')
    .maybeSingle();

  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: 'not_found' };
  const task = mapRow(data as BookingOpsTaskRow);
  if (input.status !== undefined && task.status !== previousResult.task.status) {
    if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
    await recordBookingOpsEvent({
      bookingOpsRecordId: recordId,
      eventType: 'task_status_changed',
      title: 'Статус задачи изменён',
      description: BOOKING_OPS_TASK_TYPE_LABELS_RU[task.taskType],
      actorType: 'admin',
      metadata: {
        taskId: task.id,
        taskType: task.taskType,
        previousStatus: previousResult.task.status,
        status: task.status,
      },
      dedupeKey: `task-status:${task.id}:${previousResult.task.status}:${task.status}:${previousResult.task.updatedAt}`,
    });
  }
  if (options?.expectedScope) await requireBookingOpsRecordScope(recordId, options.expectedScope);
  await syncLifecycleFromTask(task, options?.expectedScope);
  return { ok: true, task };
}

async function cancelObsoleteSourceTasks(
  bookingOpsRecordId: string,
  source: BookingOpsTaskSource,
  plannedTypes: Set<BookingOpsTaskType>,
  expectedScope?: ExpectedScope,
): Promise<void> {
  if (expectedScope) await requireBookingOpsRecordScope(bookingOpsRecordId, expectedScope);
  const { data, error } = await supabase
    .from('booking_ops_tasks')
    .select('id, task_type, status')
    .eq('booking_ops_record_id', bookingOpsRecordId)
    .eq('source', source)
    .in('status', BOOKING_OPS_OPEN_TASK_STATUSES);

  if (error || !data) return;

  const obsolete = (data as Array<{ id: string; task_type: string; status: BookingOpsTaskStatus }>).filter(
    (row) => !plannedTypes.has(row.task_type as BookingOpsTaskType),
  );
  if (obsolete.length === 0) return;

  const now = nowIso();
  if (expectedScope) await requireBookingOpsRecordScope(bookingOpsRecordId, expectedScope);
  await supabase
    .from('booking_ops_tasks')
    .update({ status: 'cancelled', updated_at: now })
    .eq('booking_ops_record_id', bookingOpsRecordId)
    .in('id', obsolete.map((row) => row.id));

  for (const row of obsolete) {
    if (expectedScope) await requireBookingOpsRecordScope(bookingOpsRecordId, expectedScope);
    await recordBookingOpsEvent({
      bookingOpsRecordId,
      eventType: 'task_status_changed',
      title: 'Автоматическая задача отменена',
      description: BOOKING_OPS_TASK_TYPE_LABELS_RU[row.task_type as BookingOpsTaskType],
      actorType: 'system',
      metadata: {
        taskId: row.id,
        taskType: row.task_type,
        previousStatus: row.status,
        status: 'cancelled',
      },
      dedupeKey: `task-status:${row.id}:${row.status}:cancelled:${now}`,
    });
  }
}

async function cancelObsoleteReadinessTasks(
  bookingOpsRecordId: string,
  plannedTypes: Set<BookingOpsTaskType>,
  expectedScope?: ExpectedScope,
): Promise<void> {
  await cancelObsoleteSourceTasks(bookingOpsRecordId, 'readiness_gate', plannedTypes, expectedScope);
}

async function upsertPlannedTask(
  record: BookingOpsRecord,
  item: BookingOpsTaskPlanItem,
  source: BookingOpsTaskSource = 'readiness_gate',
  expectedScope?: ExpectedScope,
): Promise<{ created: boolean; taskType: BookingOpsTaskType }> {
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const existing = await findOpenTaskByType(record.id, item.taskType);
  if (existing) {
    const metadataChanged =
      JSON.stringify(existing.metadata) !== JSON.stringify(item.metadata ?? {});
    if (
      existing.title !== item.title
      || existing.description !== item.description
      || existing.priority !== item.priority
      || metadataChanged
    ) {
      if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
      await supabase
        .from('booking_ops_tasks')
        .update({
          title: item.title,
          description: item.description,
          priority: item.priority,
          metadata: {
            ...existing.metadata,
            ...(item.metadata ?? {}),
            readinessStatus: item.metadata?.readinessStatus,
          },
          updated_at: nowIso(),
        })
        .eq('id', existing.id)
        .eq('booking_ops_record_id', record.id);
    }
    return { created: false, taskType: item.taskType };
  }

  const latest = await findLatestTaskByType(record.id, item.taskType);
  if (latest && (latest.status === 'completed' || latest.status === 'cancelled')) {
    return { created: false, taskType: item.taskType };
  }

  const created = await createBookingOpsTask({
    bookingOpsRecordId: record.id,
    bookingId: record.bookingId,
    taskType: item.taskType,
    title: item.title,
    description: item.description,
    priority: item.priority,
    source,
    metadata: {
      ...(item.metadata ?? {}),
      readinessStatus: item.metadata?.readinessStatus,
    },
  }, { expectedScope });
  requireImportStep(created,'task_create');
  return {
    created: created.ok ? created.created : false,
    taskType: item.taskType,
  };
}

export type BookingOpsTaskSyncResult = {
  ok: boolean;
  plan: ReturnType<typeof syncBookingOpsTasksForReadiness>;
  preparation: ReturnType<typeof planBookingOpsPreparation>;
  tasks: BookingOpsTask[];
  error?: string;
};

export async function applyBookingOpsTaskSync(
  record: BookingOpsRecord,
  expectedScope?: ExpectedScope,
): Promise<BookingOpsTaskSyncResult> {
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const drafts = await fetchTelegramDraftStatusesForRecord(record.id);
  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  const readiness = computeBookingReadiness({ ...record, telegramDrafts: drafts });
  const plan = syncBookingOpsTasksForReadiness(record, readiness);
  const plannedTypes = new Set(plan.items.map((item) => item.taskType));

  await cancelObsoleteReadinessTasks(record.id, plannedTypes, expectedScope);
  for (const item of plan.items) {
    await upsertPlannedTask(record, item, 'readiness_gate', expectedScope);
  }

  const listedBeforeTurnover = requireImportStep(await listBookingOpsTasksForRecord(record.id, { expectedScope }),'task_list_before_turnover');
  const tasksBeforeTurnover = listedBeforeTurnover.ok ? listedBeforeTurnover.tasks : [];
  const preparation = planBookingOpsPreparation(record, tasksBeforeTurnover);
  const preparationTypes = new Set<BookingOpsTaskType>(preparation.requiredTaskTypes);
  await cancelObsoleteSourceTasks(record.id, 'system', preparationTypes, expectedScope);

  let turnoverStarted = false;
  for (const item of preparation.items) {
    const result = await upsertPlannedTask(record, item, 'system', expectedScope);
    turnoverStarted = turnoverStarted || result.created;
  }

  if (turnoverStarted && !tasksBeforeTurnover.some((task) => task.source === 'system')) {
    if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
    await recordBookingOpsEvent({
      bookingOpsRecordId: record.id,
      eventType: 'turnover_started',
      title: 'Начата подготовка объекта после выезда',
      description: 'Создан внутренний план подготовки. Внешние сообщения не отправлялись.',
      actorType: 'system',
      metadata: { source: 'automation_engine_v1' },
      dedupeKey: `turnover-started:${record.id}`,
    });
  }

  const listed = requireImportStep(await listBookingOpsTasksForRecord(record.id, { expectedScope }),'task_list');
  const allTasks = listed.ok ? listed.tasks : [];
  const finalPreparation = planBookingOpsPreparation(record, allTasks);
  const readinessGate = computePropertyReadinessGate(record, allTasks);
  const gateToUnitStatus: Record<typeof readinessGate.status, BookingOpsUnitReadinessStatus> = {
    not_ready: finalPreparation.unitReadinessStatus,
    cleaning_required: 'cleaning_pending',
    linen_required: 'linen_pending',
    inspection_required: 'inspection_pending',
    ready: 'ready',
  };
  const unitReadiness = gateToUnitStatus[readinessGate.status];
  if (unitReadiness !== record.unitReadinessStatus) {
    const previous = record.unitReadinessStatus ?? 'not_ready';
    if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
    let readinessUpdate = supabase
      .from('booking_ops_records')
      .update({ unit_readiness_status: unitReadiness, updated_at: nowIso() })
      .eq('id', record.id);
    if (expectedScope) {
      readinessUpdate = readinessUpdate
        .eq('account_id', expectedScope.accountId)
        .eq('property_id', expectedScope.propertyId);
    }
    await readinessUpdate;
    if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
    await recordBookingOpsEvent({
      bookingOpsRecordId: record.id,
      eventType: 'unit_readiness_changed',
      title: 'Статус готовности объекта изменился',
      description: `Новый статус: ${BOOKING_OPS_UNIT_READINESS_STATUS_LABELS_RU[unitReadiness]}`,
      actorType: 'system',
      metadata: {
        previousUnitReadinessStatus: previous,
        unitReadinessStatus: unitReadiness,
      },
      dedupeKey: `unit-readiness:${record.id}:${previous}:${unitReadiness}`,
    });
  }

  if (expectedScope) await requireBookingOpsRecordScope(record.id, expectedScope);
  await recordBookingOpsReadinessEvent({
    bookingOpsRecordId: record.id,
    readinessStatus: readiness.status,
    missingCount: readiness.missingItems.length,
    sourceVersion: record.updatedAt,
  });

  requireImportStep(await syncBookingOpsCommunications({
    record: { ...record, readiness },
    tasks: allTasks,
    expectedScope,
  }),'communication_intents');

  if (!listed.ok) {
    return { ok: false, plan, preparation: finalPreparation, tasks: [], error: listed.error };
  }
  return { ok: true, plan, preparation: finalPreparation, tasks: listed.tasks };
}

export function parseCreateManualBookingOpsTaskInput(
  body: Record<string, unknown>,
  bookingOpsRecordId: string,
): { ok: true; input: CreateBookingOpsTaskInput } | { ok: false; error: string } {
  const taskType = normalizeBookingOpsTaskType(body.taskType ?? body.task_type);
  if (!taskType) return { ok: false, error: 'invalid_task_type' };

  const title = text(body.title) || undefined;
  const description = text(body.description) || null;
  const priority = normalizeBookingOpsTaskPriority(body.priority) ?? 'normal';
  const source = normalizeBookingOpsTaskSource(body.source) ?? 'manual';

  return {
    ok: true,
    input: {
      bookingOpsRecordId,
      bookingId: text(body.bookingId ?? body.booking_id) || null,
      taskType,
      title: title ?? BOOKING_OPS_TASK_TYPE_LABELS_RU[taskType],
      description,
      priority,
      source,
      dueAt: text(body.dueAt ?? body.due_at) || null,
      metadata: (body.metadata as Record<string, unknown>) ?? {},
    },
  };
}

export function parseUpdateBookingOpsTaskInput(
  body: Record<string, unknown>,
): { ok: true; input: UpdateBookingOpsTaskInput } | { ok: false; error: string } {
  const input: UpdateBookingOpsTaskInput = {};
  if ('status' in body) {
    const status = normalizeBookingOpsTaskStatus(body.status);
    if (!status) return { ok: false, error: 'invalid_status' };
    input.status = status;
  }
  if ('priority' in body) {
    const priority = normalizeBookingOpsTaskPriority(body.priority);
    if (!priority) return { ok: false, error: 'invalid_priority' };
    input.priority = priority;
  }
  if ('description' in body) {
    input.description = text(body.description) || null;
  }
  if (Object.keys(input).length === 0) return { ok: false, error: 'empty_patch' };
  return { ok: true, input };
}
