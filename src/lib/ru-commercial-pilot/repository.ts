import { supabase } from '@/lib/supabase';
import {
  emptyTimestamps,
  isPilotReportForState,
  type RuCommercialPilotState,
  type RuCommercialPilotStatus,
  type RuCommercialPilotTimestamps,
} from './lifecycle';
import type { OwnershipProbe, ReadinessProbe, RuCommercialPilotStore, PilotMetricsProbe } from './service';
import { isOperationallyReadyForPilotProperty } from '@/lib/ops-v17/service';

type LifecycleRow = {
  account_id: string;
  property_id: string;
  status: RuCommercialPilotStatus;
  setup_started_at: string | null;
  ready_at: string | null;
  pilot_started_at: string | null;
  pilot_ends_at: string | null;
  pilot_completed_at: string | null;
  report_ready_at: string | null;
  continuation_decided_at: string | null;
  report_json?: unknown;
};

function parseTs(value: string | null): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function rowToState(row: LifecycleRow): RuCommercialPilotState {
  const timestamps: RuCommercialPilotTimestamps = {
    setupStartedAt: parseTs(row.setup_started_at),
    readyAt: parseTs(row.ready_at),
    pilotStartedAt: parseTs(row.pilot_started_at),
    pilotEndsAt: parseTs(row.pilot_ends_at),
    pilotCompletedAt: parseTs(row.pilot_completed_at),
    reportReadyAt: parseTs(row.report_ready_at),
    continuationDecidedAt: parseTs(row.continuation_decided_at),
  };
  const state: RuCommercialPilotState = {
    accountId: row.account_id, propertyId: row.property_id, status: row.status, timestamps,
  };
  if (isPilotReportForState(state, row.report_json)) state.report = row.report_json;
  return state;
}

function stateToRow(state: RuCommercialPilotState): Omit<LifecycleRow, never> & {
  updated_at: string;
} {
  return {
    account_id: state.accountId,
    property_id: state.propertyId,
    status: state.status,
    setup_started_at: toIso(state.timestamps.setupStartedAt),
    ready_at: toIso(state.timestamps.readyAt),
    pilot_started_at: toIso(state.timestamps.pilotStartedAt),
    pilot_ends_at: toIso(state.timestamps.pilotEndsAt),
    pilot_completed_at: toIso(state.timestamps.pilotCompletedAt),
    report_ready_at: toIso(state.timestamps.reportReadyAt),
    continuation_decided_at: toIso(state.timestamps.continuationDecidedAt),
    ...(state.report ? { report_json: state.report } : {}),
    updated_at: new Date().toISOString(),
  };
}

export function createSupabaseRuCommercialPilotStore(): RuCommercialPilotStore {
  return {
    async get(accountId, propertyId) {
      const { data, error } = await supabase
        .from('ru_commercial_pilot_lifecycle')
        .select('*')
        .eq('account_id', accountId)
        .eq('property_id', propertyId)
        .maybeSingle();
      if (error || !data) return null;
      return rowToState(data as LifecycleRow);
    },

    async compareAndSet(accountId, propertyId, expectedStatus, next) {
      if (expectedStatus === null) {
        const { error } = await supabase.from('ru_commercial_pilot_lifecycle').insert(stateToRow(next));
        return !error;
      }
      const { data, error } = await supabase
        .from('ru_commercial_pilot_lifecycle')
        .update(stateToRow(next))
        .eq('account_id', accountId)
        .eq('property_id', propertyId)
        .eq('status', expectedStatus)
        .select('account_id')
        .maybeSingle();
      if (error) return false;
      return Boolean(data);
    },

    async upsertIfAbsent(state) {
      const existing = await this.get(state.accountId, state.propertyId);
      if (existing) return existing;
      const { error } = await supabase.from('ru_commercial_pilot_lifecycle').insert(stateToRow(state));
      if (error) {
        const again = await this.get(state.accountId, state.propertyId);
        if (again) return again;
        throw new Error(error.message);
      }
      return state;
    },
  };
}

/**
 * Ownership: property must belong to account via multitenant `properties` table.
 * property_id is stored as text; matches properties.id::text.
 */
export const supabaseOwnsProperty: OwnershipProbe = async (accountId, propertyId) => {
  const { data, error } = await supabase
    .from('properties')
    .select('id')
    .eq('account_id', accountId)
    .eq('id', propertyId)
    .maybeSingle();
  if (error || !data) return false;
  return true;
};

export const supabaseReadinessProbe: ReadinessProbe = async (accountId, propertyId) =>
  isOperationallyReadyForPilotProperty(accountId, propertyId);

export function emptyLifecycleState(
  accountId: string,
  propertyId: string,
  status: RuCommercialPilotStatus = 'application',
): RuCommercialPilotState {
  return { accountId, propertyId, status, timestamps: emptyTimestamps() };
}


/** Account already resolved from authenticated membership. Recheck property ownership,
 * lifecycle scope, and the persisted report contract before exposing a snapshot. */
export async function readOwnedPilotReport(accountId: string, propertyId: string) {
  if (!await supabaseOwnsProperty(accountId, propertyId)) return null;
  const state = await createSupabaseRuCommercialPilotStore().get(accountId, propertyId);
  if (!state || state.accountId !== accountId || state.propertyId !== propertyId
      || !['report_ready','continued','stopped'].includes(state.status)
      || !isPilotReportForState(state, state.report)) return null;
  return state.report;
}

/** Exact aggregate counts only. No guest PII and no cross-tenant records. */
export const supabasePilotMetrics: PilotMetricsProbe = async ({ accountId, propertyId, start, end }) => {
  const booking = supabase.from('booking_ops_records').select('id', { count: 'exact', head: true })
    .eq('account_id', accountId).eq('property_id', propertyId)
    .neq('source_type', 'owner_block').neq('source_type', 'maintenance_block')
    .gte('created_at', start).lt('created_at', end);
  const conversations = supabase.from('conversations').select('id', { count: 'exact', head: true })
    .eq('account_id', accountId).eq('property_id', propertyId).eq('participant_type', 'guest')
    .gte('created_at', start).lt('created_at', end);
  const turns = (role: 'user' | 'assistant' | 'operator') =>
    supabase.from('message_turns').select('id,conversations!inner(id)', { count: 'exact', head: true })
      .eq('account_id', accountId).eq('conversations.account_id', accountId)
      .eq('conversations.property_id', propertyId).eq('conversations.participant_type', 'guest')
      .eq('role', role).gte('created_at', start).lt('created_at', end);
  const rows = await Promise.all([booking, conversations, turns('user'), turns('assistant'), turns('operator')]);
  const counts = rows.map(row => {
    if (row.error || typeof row.count !== 'number' || !Number.isSafeInteger(row.count) || row.count < 0)
      throw new Error('pilot_report_metrics_unavailable');
    return row.count;
  });
  return { bookingRecordsCreated: counts[0], guestConversationsCreated: counts[1],
    guestUserTurns: counts[2], guestAssistantTurns: counts[3], guestOperatorTurns: counts[4] };
};
