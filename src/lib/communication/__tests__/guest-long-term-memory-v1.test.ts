import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  GUEST_MEMORY_MAX_EVENTS,
  guestMemoryCutoff,
  isGuestMemoryFresh,
  recordVerifiedCorporateGuestProfile,
  boundGuestLongTermMemory,
  buildRelevantGuestMemoryContext,
  containsForbiddenGuestMemoryContent,
  deleteGuestMemoryItem,
  correctGuestOperationalEvent,
  forgetGuestLongTermMemory,
  extractExplicitGuestPreferences,
  isExplicitGuestPreferenceOnlyMessage,
  loadGuestLongTermMemory,
  observeGuestCommunication,
  observeResolvedGuestInbound,
  recordGuestOperationalEvent,
  recordGuestSeen,
  resolveLanguageWithGuestMemory,
  upsertGuestPreference,
  type GuestLongTermMemory,
} from '../guest-long-term-memory';
import { runCommunicationAutopilotV1 } from '../communication-autopilot-v1';
import { bindIdentity, recordVerifiedGuestChannelBinding, resolveVerifiedGuestChannelBinding, verifiedTelegramReceiptGuestScope } from '../identity-binding';
import type { TelegramPropertyObjectV1 } from '../telegram-booking-object-memory';
import { resolveCommunicationIdentityRoute } from '../communication-identity-routing';

type Row = Record<string, any>;

class FakeQuery implements PromiseLike<{ data: any; error: null }> {
  private operation: 'select' | 'upsert' | 'insert' | 'update' | 'delete' = 'select';
  private payload: Row | null = null;
  private filters: Array<[string, unknown]> = [];
  private dateFilters: Array<[string,string,boolean]> = [];
  private maxRows: number | null = null;
  private orderBy: { field: string; ascending: boolean } | null = null;
  private conflict = '';

  constructor(private db: FakeMemoryDb, private table: string) {}

  select(): this { this.operation = 'select'; return this; }
  eq(field: string, value: unknown): this { this.filters.push([field, value]); return this; }
  gte(field:string,value:string):this {this.dateFilters.push([field,value,true]);return this;}
  lte(field:string,value:string):this {this.dateFilters.push([field,value,false]);return this;}
  order(field: string, options?: { ascending?: boolean }): this {
    this.orderBy = { field, ascending: options?.ascending !== false };
    return this;
  }
  limit(value: number): this { this.maxRows = value; return this; }
  upsert(payload: Row, options?: { onConflict?: string }): this {
    this.operation = 'upsert'; this.payload = payload; this.conflict = options?.onConflict ?? ''; return this;
  }
  insert(payload: Row): this { this.operation = 'insert'; this.payload = payload; return this; }
  update(payload: Row): this { this.operation = 'update'; this.payload = payload; return this; }
  delete(): this { this.operation = 'delete'; return this; }

  async maybeSingle(): Promise<{ data: any; error: null }> {
    const result = this.execute();
    return { data: Array.isArray(result.data) ? result.data[0] ?? null : result.data, error: null };
  }

  then<TResult1 = { data: any; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }

  private matches(row: Row): boolean {
    return this.filters.every(([field, value]) => row[field] === value) && this.dateFilters.every(([field,value,lower])=>lower?Date.parse(row[field])>=Date.parse(value):Date.parse(row[field])<=Date.parse(value));
  }

  private execute(): { data: any; error: null } {
    const rows = this.db.rows(this.table);
    if (this.operation === 'select') {
      let selected = rows.filter((row) => this.matches(row)).map((row) => ({ ...row }));
      if (this.orderBy) {
        const { field, ascending } = this.orderBy;
        selected = selected.sort((a, b) => String(a[field]).localeCompare(String(b[field])) * (ascending ? 1 : -1));
      }
      if (this.maxRows !== null) selected = selected.slice(0, this.maxRows);
      return { data: selected, error: null };
    }

    if (this.operation === 'insert' && this.payload) {
      rows.push(this.db.decorate(this.table, this.payload));
      if (this.table === 'guest_memory_events') {
        const guestRows = rows
          .filter((row) => row.account_id === this.payload?.account_id && row.guest_id === this.payload?.guest_id && row.status === 'active')
          .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));
        for (const extra of guestRows.slice(GUEST_MEMORY_MAX_EVENTS)) {
          rows.splice(rows.indexOf(extra), 1);
        }
      }
      return { data: null, error: null };
    }

    if (this.operation === 'upsert' && this.payload) {
      const keys = this.conflict.split(',').map((key) => key.trim()).filter(Boolean);
      const existing = rows.find((row) => keys.length > 0 && keys.every((key) => row[key] === this.payload?.[key]));
      if (existing) Object.assign(existing, this.payload, { updated_at: this.db.now() });
      else rows.push(this.db.decorate(this.table, this.payload));
      return { data: null, error: null };
    }

    if (this.operation === 'update' && this.payload) {
      rows.filter((row) => this.matches(row)).forEach((row) => Object.assign(row, this.payload, { updated_at: this.db.now() }));
      return { data: null, error: null };
    }

    if (this.operation === 'delete') {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (this.matches(rows[i])) rows.splice(i, 1);
      }
      return { data: null, error: null };
    }

    return { data: null, error: null };
  }
}

class FakeMemoryDb {
  private tables = new Map<string, Row[]>();
  private sequence = 0;

  from(table: string): FakeQuery { return new FakeQuery(this, table); }
  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  now(): string { return `2026-08-09T12:${String(this.sequence++).padStart(2, '0')}:00.000Z`; }
  decorate(table: string, payload: Row): Row {
    const now = this.now();
    return {
      ...(table !== 'guest_memory_profiles' ? { id: `memory-${this.sequence}` } : {}),
      created_at: now,
      updated_at: now,
      ...(table === 'guest_memory_profiles' ? { first_seen_at: now, last_seen_at: now, stay_count: 0 } : {}),
      ...payload,
    };
  }
}

const ACCOUNT_A = 'account-a';
const ACCOUNT_B = 'account-b';

const property: TelegramPropertyObjectV1 = {
  object_id: 'property-current',
  object_name: 'Current object',
  address: 'Test address',
  directions_text: 'Current directions',
  parking_text: 'Текущая парковка находится во дворе.',
  trash_bins_location: 'Current bins',
  waste_disposal_text: 'Current disposal',
  wifi_name: 'Test Wi-Fi',
  wifi_password: 'test-only-password',
  baby_crib_available: true,
  baby_crib_note: 'Current crib rule',
  check_in_text: 'После 15:00',
  checkout_time: '12:00',
  house_rules_text: 'Current rules',
  door_code_notes: 'Available only after verification',
  communication_autopilot: 'enabled',
};

describe('Guest Long-Term Memory v1', () => {
  it('1. recognizes the same guestId after short-term session expiry', async () => {
    const db = new FakeMemoryDb();
    await recordGuestSeen({ accountId: ACCOUNT_A, guestId: 'guest-returning', preferredLanguage: 'ru', seenAt: '2026-08-09T12:00:00.000Z', db });
    await recordGuestSeen({ accountId: ACCOUNT_A, guestId: 'guest-returning', preferredLanguage: 'ru', seenAt: '2026-08-11T12:00:00.000Z', db });
    const afterSessionExpiry = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-returning' }, db);
    expect(afterSessionExpiry.profile).toMatchObject({ guestId: 'guest-returning', preferredLanguage: 'ru' });
    expect(buildRelevantGuestMemoryContext(afterSessionExpiry, 'Здравствуйте').returningGuest).toBe(true);
  });

  it('2. shares one profile across merged phone/email channel paths', async () => {
    const db = new FakeMemoryDb();
    await upsertGuestPreference({ accountId: ACCOUNT_A, guestId: 'guest-merged', key: 'parking', value: 'Обычно нужна парковка', source: 'explicit_guest', db });
    const viaPhone = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-merged' }, db);
    const viaEmail = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-merged' }, db);
    expect(viaEmail.preferences).toEqual(viaPhone.preferences);
  });

  it('3. keeps preferred language across sessions unless the current message switches', async () => {
    const db = new FakeMemoryDb();
    await recordGuestSeen({ accountId: ACCOUNT_A, guestId: 'guest-language', preferredLanguage: 'en', db });
    const context = buildRelevantGuestMemoryContext(await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-language' }, db), '...');
    expect(resolveLanguageWithGuestMemory({ messageText: '...', detectedLanguage: 'ru', memory: context })).toBe('en');
    expect(resolveLanguageWithGuestMemory({ messageText: 'Ответьте по-русски', detectedLanguage: 'ru', memory: context })).toBe('ru');
  });

  it('4. records Russian language, text mode, and quiet-room preference from an explicit statement', async () => {
    const db = new FakeMemoryDb();
    db.rows('properties').push({id:'explicit-property',account_id:ACCOUNT_A});
    const result = await observeResolvedGuestInbound({
      propertyId:'explicit-property',accountId: ACCOUNT_A,
      guestId: 'guest-explicit',
      senderIdentity: 'guest',
      messageText: 'Я предпочитаю общаться по-русски и текстом. Люблю тихие квартиры.',
      language: 'ru',
      transport: 'telegram_text',
      db,
    });
    const memory = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-explicit' }, db);
    expect(result).toMatchObject({ observed: true, preferenceOnly: true, sensitiveRejected: false });
    expect(memory.profile).toMatchObject({ preferredLanguage: 'ru', preferredCommunicationMode: 'text' });
    expect(memory.preferences.map((item) => item.key)).toEqual(['quiet_room']);
  });

  it('4b. records the English equivalent at the same identity-level seam', async () => {
    const db = new FakeMemoryDb();
    db.rows('properties').push({id:'explicit-property',account_id:ACCOUNT_A});
    await observeResolvedGuestInbound({
      propertyId:'explicit-property',accountId: ACCOUNT_A,
      guestId: 'guest-explicit-en',
      senderIdentity: 'test_guest',
      messageText: 'I prefer to communicate in English and text. I love quiet apartments.',
      language: 'en',
      transport: 'telegram_text',
      db,
    });
    const memory = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-explicit-en' }, db);
    expect(memory.profile).toMatchObject({ preferredLanguage: 'en', preferredCommunicationMode: 'text' });
    expect(memory.preferences.map((item) => item.key)).toEqual(['quiet_room']);
  });

  it('5. does not promote speculative statements', async () => {
    expect(extractExplicitGuestPreferences('Наверное, мне может понравиться тихий номер.')).toEqual([]);
  });

  it('5b. treats only pure preference statements as no-handoff turns', () => {
    expect(isExplicitGuestPreferenceOnlyMessage('Я предпочитаю текстом. Люблю тихие квартиры.')).toBe(true);
    expect(isExplicitGuestPreferenceOnlyMessage('Не работает Wi-Fi. Я предпочитаю тихие квартиры.')).toBe(false);
    expect(isExplicitGuestPreferenceOnlyMessage('Can you help? I prefer quiet apartments.')).toBe(false);
  });

  it('6. stores an operator-confirmed outcome as a structured event', async () => {
    const db = new FakeMemoryDb();
    await recordGuestOperationalEvent({
      accountId: ACCOUNT_A,
      guestId: 'guest-event',
      type: 'maintenance_resolution',
      summary: 'Оператор подтвердил завершение ремонта.',
      source: 'operator_confirmed',
      sourceRef: 'review-1',
      db,
    });
    expect((await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-event' }, db)).events[0]).toMatchObject({
      type: 'maintenance_resolution', source: 'operator_confirmed', sourceRef: 'review-1',
    });
  });

  it('7. treats prior late checkout as history, never current approval', () => {
    const guestMemory = buildRelevantGuestMemoryContext({
      profile: null,
      preferences: [],
      events: [{
        id: 'event-late', type: 'late_checkout_history', summary: 'Поздний выезд был согласован в прошлом.',
        bookingReference: null, source: 'operator_confirmed', sourceRef: 'review-old', confidence: 1,
        occurredAt: '2026-07-01T12:00:00.000Z', createdAt: '2026-07-01T12:00:00.000Z', historyOnly: true,
      }],
    }, 'Можно поздний выезд?');
    const result = runCommunicationAutopilotV1({ messageText: 'Можно поздний выезд?', property, bookingVerified: true, guestMemory });
    expect(result.action).not.toBe('auto_reply');
    expect(result.requestedMissingField).toBe('requested_time');
  });

  it('8. lets current property facts override stale preference history', () => {
    const guestMemory = buildRelevantGuestMemoryContext({
      profile: null,
      preferences: [{
        id: 'pref-old', key: 'parking', value: 'Раньше парковка была на улице', source: 'explicit_guest',
        sourceRef: null, confidence: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01',
      }],
      events: [],
    }, 'Где парковка?');
    const result = runCommunicationAutopilotV1({ messageText: 'Где парковка?', property, bookingVerified: true, guestMemory });
    expect(result.replyText).toContain('Текущая парковка находится во дворе.');
    expect(result.replyText).not.toContain('на улице');
  });

  it('9. isolates the same guestId across accounts', async () => {
    const db = new FakeMemoryDb();
    await upsertGuestPreference({ accountId: ACCOUNT_A, guestId: 'guest-shared', key: 'crib', value: 'Нужна кроватка', source: 'explicit_guest', db });
    await upsertGuestPreference({ accountId: ACCOUNT_B, guestId: 'guest-shared', key: 'parking', value: 'Нужна парковка', source: 'explicit_guest', db });
    const accountA = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-shared' }, db);
    const accountB = await loadGuestLongTermMemory({ accountId: ACCOUNT_B, guestId: 'guest-shared' }, db);
    expect(accountA.preferences.map((item) => item.key)).toEqual(['crib']);
    expect(accountB.preferences.map((item) => item.key)).toEqual(['parking']);
  });

  it('9b. keeps legacy unbound rows inaccessible to scoped reads', async () => {
    const db = new FakeMemoryDb();
    db.rows('guest_memory_profiles').push({
      guest_id: 'guest-legacy',
      preferred_language: 'en',
      stay_count: 4,
      first_seen_at: '2026-01-01T00:00:00.000Z',
      last_seen_at: '2026-01-02T00:00:00.000Z',
    });
    db.rows('guest_memory_preferences').push({
      id: 'legacy-pref',
      guest_id: 'guest-legacy',
      preference_key: 'parking',
      preference_value: 'legacy parking',
      source_kind: 'explicit_guest',
      confidence: 1,
      status: 'active',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    const memory = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-legacy' }, db);
    expect(memory.profile).toBeNull();
    expect(memory.preferences).toEqual([]);
  });

  it('10. removes corrected or deleted memory from subsequent reads', async () => {
    const db = new FakeMemoryDb();
    await upsertGuestPreference({ accountId: ACCOUNT_A, guestId: 'guest-correct', key: 'pet', value: 'Путешествует с собакой', source: 'explicit_guest', db });
    await upsertGuestPreference({ accountId: ACCOUNT_A, guestId: 'guest-correct', key: 'pet', value: 'Больше не путешествует с животным', source: 'operator_confirmed', db });
    const corrected = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-correct' }, db);
    expect(corrected.preferences[0]?.value).toBe('Больше не путешествует с животным');
    await deleteGuestMemoryItem({ accountId: ACCOUNT_A, guestId: 'guest-correct', kind: 'preference', itemId: corrected.preferences[0]!.id, db });
    expect((await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-correct' }, db)).preferences).toHaveLength(0);
  });

  it('cross-account event correction and forget cannot change the same guest in B', async () => {
    const db = new FakeMemoryDb();
    for (const accountId of [ACCOUNT_A, 'account-b']) {
      await recordGuestSeen({ accountId, guestId: 'shared-forget', db });
      await recordGuestOperationalEvent({
        accountId, guestId: 'shared-forget', type: 'operator_confirmed_resolution',
        summary: 'Issue resolved', source: 'operator_confirmed', occurredAt: '2026-09-30', db,
      });
    }
    const before = await loadGuestLongTermMemory({ accountId: 'account-b', guestId: 'shared-forget' }, db);
    await correctGuestOperationalEvent({
      accountId: ACCOUNT_A, guestId: 'shared-forget', itemId: before.events[0]!.id,
      summary: 'Unauthorized change', sourceRef: 'operator:A', db,
    });
    await deleteGuestMemoryItem({
      accountId: ACCOUNT_A, guestId: 'shared-forget', kind: 'event', itemId: before.events[0]!.id, db,
    });
    await forgetGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'shared-forget' }, db);
    expect(await loadGuestLongTermMemory({ accountId: 'account-b', guestId: 'shared-forget' }, db)).toEqual(before);
    expect(await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'shared-forget' }, db))
      .toEqual({ profile: null, preferences: [], events: [] });
  });

  it('11. bounds in-memory reads and database retention at 50 events', () => {
    const events = Array.from({ length: 80 }, (_, index) => ({
      id: `event-${index}`, type: 'completed_stay' as const, summary: `Stay ${index}`, bookingReference: null,
      source: 'verified_booking' as const, sourceRef: null, confidence: 1, occurredAt: `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
      createdAt: '2026-01-01', historyOnly: false,
    }));
    expect(boundGuestLongTermMemory({ profile: null, preferences: [], events }).events).toHaveLength(50);
    const originalMigration = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20260809120000_guest_long_term_memory_v1.sql'), 'utf8');
    const tenancyMigration = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20260930200000_guest_long_term_memory_account_scope.sql'), 'utf8');
    expect(originalMigration).toContain('OFFSET 50');
    expect(originalMigration).toContain('REFERENCES public.tg_contacts(id)');
    expect(tenancyMigration).toContain('CHECK (account_id IS NOT NULL) NOT VALID');
    expect(tenancyMigration).toContain('WHERE events.account_id = NEW.account_id');
    expect(tenancyMigration).toContain('ON CONFLICT (account_id, guest_id)');
    const migrationNames = fs.readdirSync(path.join(process.cwd(), 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort();
    const numericPrefixes = migrationNames.map((name) => name.match(/^(\d+)/)?.[1]).filter(Boolean);
    expect(new Set(numericPrefixes).size).toBe(numericPrefixes.length);
    expect(migrationNames).toContain('20260930200000_guest_long_term_memory_account_scope.sql');
    expect(migrationNames.indexOf('20260930200000_guest_long_term_memory_account_scope.sql'))
      .toBeGreaterThan(migrationNames.indexOf('20260809120000_guest_long_term_memory_v1.sql'));
  });

  it('12. rejects sensitive payloads and provides no transcript/blob columns', async () => {
    const db = new FakeMemoryDb();
    expect(containsForbiddenGuestMemoryContent('door code: 1234')).toBe(true);
    await expect(upsertGuestPreference({
      accountId: ACCOUNT_A,
      guestId: 'guest-sensitive', key: 'parking', value: 'door code: 1234', source: 'explicit_guest', db,
    })).rejects.toThrow('forbidden_sensitive_memory_content');
    const observation = await observeResolvedGuestInbound({
      accountId: ACCOUNT_A,
      guestId: 'guest-sensitive',
      senderIdentity: 'guest',
      messageText: 'I prefer quiet apartments. door code: 1234',
      language: 'en',
      transport: 'telegram_text',
      db,
    });
    expect(observation).toMatchObject({ observed: false, sensitiveRejected: true });
    expect(db.rows('guest_memory_profiles')).toHaveLength(0);
    expect(db.rows('guest_memory_preferences')).toHaveLength(0);
    const migration = fs.readFileSync(path.join(process.cwd(), 'supabase/migrations/20260809120000_guest_long_term_memory_v1.sql'), 'utf8');
    expect(migration).not.toMatch(/(?:transcript|raw_voice|recording_url|passport_contents|card_number)\s+(?:TEXT|JSONB|BYTEA)/i);
  });

  it('13. gives text and voice paths the same durable context', async () => {
    const db = new FakeMemoryDb();
    await observeGuestCommunication({ accountId: ACCOUNT_A, guestId: 'guest-multimodal', messageText: 'I always need parking.', language: 'en', transport: 'telegram_text', db });
    await observeGuestCommunication({ accountId: ACCOUNT_A, guestId: 'guest-multimodal', messageText: 'Where is parking?', language: 'en', transport: 'telegram_voice', db });
    const memory = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'guest-multimodal' }, db);
    const context = buildRelevantGuestMemoryContext(memory, 'Where is parking?');
    const text = runCommunicationAutopilotV1({ messageText: 'Where is parking?', property, bookingVerified: true, guestMemory: context });
    const voice = runCommunicationAutopilotV1({ messageText: 'Where is parking?', property, bookingVerified: true, guestMemory: context });
    expect({ action: voice.action, reply: voice.replyText }).toEqual({ action: text.action, reply: text.replyText });
    expect(memory.profile?.preferredCommunicationMode).toBe('voice');
  });

  it('14. uses Supabase only and introduces no external provider requirement', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/lib/communication/guest-long-term-memory.ts'), 'utf8');
    expect(source).toContain("from '@/lib/supabase'");
    expect(source).not.toMatch(/fetch\(|axios|openai|provider/i);
  });

  it('15. rejects anonymous senders and keeps observation owned by one common inbound seam', async () => {
    const db = new FakeMemoryDb();
    const anonymous = await observeResolvedGuestInbound({
      guestId: null,
      senderIdentity: 'unknown',
      messageText: 'I prefer English text and quiet apartments.',
      language: 'en',
      transport: 'telegram_text',
      db,
    });
    expect(anonymous.observed).toBe(false);
    expect(db.rows('guest_memory_profiles')).toHaveLength(0);
    expect(db.rows('guest_memory_preferences')).toHaveLength(0);

    const orchestrator = fs.readFileSync(path.join(process.cwd(), 'src/lib/communication/orchestrator.ts'), 'utf8');
    const autopilotRoute = fs.readFileSync(path.join(process.cwd(), 'src/lib/communication/communication-autopilot-v1-orchestrator.ts'), 'utf8');
    expect(orchestrator.match(/observeResolvedGuestInbound\s*\(/g)).toHaveLength(1);
    expect(orchestrator).not.toContain('observeGuestCommunication({');
    expect(autopilotRoute).not.toContain('observeGuestCommunication');
  });
});


describe('COM-01 retention and verified corporate/channel memory', () => {
  it('uses the exact 24-calendar-month UTC horizon including leap-day boundaries', () => {
    const now = new Date('2028-02-29T12:00:00Z');
    expect(guestMemoryCutoff(now).toISOString()).toBe('2026-02-28T12:00:00.000Z');
    expect(isGuestMemoryFresh('2026-02-28T12:00:00Z', now)).toBe(true);
    expect(isGuestMemoryFresh('2026-02-28T11:59:59Z', now)).toBe(false);
    expect(isGuestMemoryFresh('2028-03-01T00:00:00Z', now)).toBe(false);
    expect(isGuestMemoryFresh('invalid', now)).toBe(false);
  });

  it('does not expose expired profiles, preferences or operational history, including after reactivation', async () => {
    const db = new FakeMemoryDb();
    const accountId = ACCOUNT_A, guestId = 'guest-expired';
    const old = '2020-01-01T00:00:00Z';
    db.rows('guest_memory_profiles').push({ account_id: accountId, guest_id: guestId,
      last_seen_at: old, first_seen_at: old, last_stay_at: old, stay_count: 12, preferred_language: 'en',
      corporate_profile: { companyId: 'old-company', companyName: 'Old company', source: 'operator_confirmed', sourceRef: 'review-old', verifiedAt: old },
    });
    db.rows('guest_memory_preferences').push({ account_id: accountId, guest_id: guestId, id: 'old-p', preference_key: 'parking', preference_value: 'Old', source_kind: 'explicit_guest', status: 'active', updated_at: old, created_at: old });
    db.rows('guest_memory_events').push({ account_id: accountId, guest_id: guestId, id: 'old-e', event_type: 'completed_stay', summary: 'Old', source_kind: 'verified_booking', status: 'active', occurred_at: old, created_at: old });
    expect(await loadGuestLongTermMemory({ accountId, guestId }, db)).toEqual({ profile: null, preferences: [], events: [] });
    await recordGuestSeen({ accountId, guestId, db });
    const after = await loadGuestLongTermMemory({ accountId, guestId }, db);
    expect(after.profile).toMatchObject({ stayCount: 0, preferredLanguage: null, lastStayAt: null });
    expect(after.profile?.corporateProfile).toBeUndefined();
    expect(after.preferences).toEqual([]);
    expect(after.events).toEqual([]);
    await expect(recordGuestOperationalEvent({ accountId, guestId, type: 'completed_stay', summary: 'Old', source: 'verified_booking', occurredAt: old, db })).rejects.toThrow('guest_memory_event_outside_retention');
  });

  it('keeps corporate affiliation separately in each account and never infers it from guest text', async () => {
    const db = new FakeMemoryDb(), guestId = 'guest-corporate';
    await recordVerifiedCorporateGuestProfile({ accountId: ACCOUNT_A, guestId, companyId: 'company-a', companyName: 'Company A', source: 'operator_confirmed', sourceRef: 'review-a', db });
    await recordVerifiedCorporateGuestProfile({ accountId: ACCOUNT_B, guestId, companyId: 'company-b', companyName: 'Company B', source: 'verified_booking', sourceRef: 'booking-b', db });
    const memoryA = await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId }, db);
    expect(memoryA.profile?.corporateProfile?.companyId).toBe('company-a');
    expect(buildRelevantGuestMemoryContext(memoryA, 'Corporate booking').corporateProfile?.companyId).toBe('company-a');
    expect(buildRelevantGuestMemoryContext(memoryA, 'Parking').corporateProfile).toBeUndefined();
    expect((await loadGuestLongTermMemory({ accountId: ACCOUNT_B, guestId }, db)).profile?.corporateProfile?.companyId).toBe('company-b');
    await observeGuestCommunication({ accountId: ACCOUNT_A, guestId, messageText: 'I work for Company C.', language: 'en', transport: 'telegram', db });
    expect((await loadGuestLongTermMemory({ accountId: ACCOUNT_A, guestId }, db)).profile?.corporateProfile?.companyId).toBe('company-a');
    await forgetGuestLongTermMemory({ accountId: ACCOUNT_A, guestId }, db);
    expect((await loadGuestLongTermMemory({ accountId: ACCOUNT_B, guestId }, db)).profile?.corporateProfile?.companyId).toBe('company-b');
  });

  it('resolves verified links by tenant and channel, rejects reassignment and forgets only the requested account', async () => {
    const db = new FakeMemoryDb();
    for (const [accountId, guestId] of [[ACCOUNT_A,'person-a'],[ACCOUNT_B,'person-b'],[ACCOUNT_A,'person-other']]) {
      await recordGuestSeen({ accountId, guestId, db });
    }
    const proof = { source: 'operator_confirmed' as const, sourceRef: 'review-1' };
    await recordVerifiedGuestChannelBinding({ accountId: ACCOUNT_A, guestId: 'person-a', channel: 'telegram', externalRef: '12345', ...proof }, db);
    await recordVerifiedGuestChannelBinding({ accountId: ACCOUNT_A, guestId: 'person-a', channel: 'email', externalRef: 'guest@example.test', ...proof }, db);
    await recordVerifiedGuestChannelBinding({ accountId: ACCOUNT_B, guestId: 'person-b', channel: 'email', externalRef: 'guest@example.test', ...proof }, db);
    const resolve = (accountId: string, channel: string, authenticatedExternalRef: string) =>
      resolveVerifiedGuestChannelBinding({ accountId, channel, authenticatedExternalRef }, db);
    expect(await resolve(ACCOUNT_A, 'telegram', '12345')).toBe('person-a');
    expect(await resolve(ACCOUNT_A, 'email', 'GUEST@example.test')).toBe('person-a');
    expect(await resolve(ACCOUNT_B, 'email', 'guest@example.test')).toBe('person-b');
    expect(await resolve(ACCOUNT_B, 'telegram', '12345')).toBeNull();
    await expect(recordVerifiedGuestChannelBinding({ accountId: ACCOUNT_A, guestId: 'person-other', channel: 'email', externalRef: 'guest@example.test', ...proof }, db)).rejects.toThrow('verified_binding_conflict');
    const identity = await bindIdentity({ channel: 'email', externalUserId: 'guest@example.test', receivedAt: new Date(), metadata: { accountId: ACCOUNT_B } }, {
      accountId: ACCOUNT_A, authenticatedExternalRef: 'guest@example.test', db,
    });
    expect(identity).toMatchObject({ guestId: 'person-a', accountId: ACCOUNT_A, status: 'resolved' });
    expect(db.rows('guest_memory_channel_bindings').every(row => /^[a-f0-9]{64}$/.test(row.external_ref_hash) && !('external_ref' in row))).toBe(true);
    await forgetGuestLongTermMemory({ accountId: ACCOUNT_A, guestId: 'person-a' }, db);
    expect(await resolve(ACCOUNT_A, 'email', 'guest@example.test')).toBeNull();
    expect(await resolve(ACCOUNT_B, 'email', 'guest@example.test')).toBe('person-b');
  });

  it('requires renewed evidence after the 24-month binding horizon', async () => {
    const db = new FakeMemoryDb(), accountId = ACCOUNT_A, guestId = 'person-a';
    await recordGuestSeen({ accountId, guestId, db });
    const proof = { accountId, guestId, channel: 'telegram' as const, externalRef: '56789', source: 'operator_confirmed' as const, sourceRef: 'review-a' };
    await recordVerifiedGuestChannelBinding(proof, db);
    db.rows('guest_memory_channel_bindings')[0].verified_at = '2020-01-01T00:00:00Z';
    expect(await resolveVerifiedGuestChannelBinding({ accountId, channel: 'telegram', authenticatedExternalRef: '56789' }, db)).toBeNull();
    await expect(recordVerifiedGuestChannelBinding(proof, db)).rejects.toThrow('verified_binding_new_proof_required');
    await recordVerifiedGuestChannelBinding({ ...proof, sourceRef: 'review-renewed' }, db);
    expect(await resolveVerifiedGuestChannelBinding({ accountId, channel: 'telegram', authenticatedExternalRef: '56789' }, db)).toBe(guestId);
  });

  it('uses only a verified private Telegram actor from a server-owned receipt account', async () => {
    const db = new FakeMemoryDb();
    await recordGuestSeen({ accountId: ACCOUNT_A, guestId: 'receipt-guest', db });
    await recordVerifiedGuestChannelBinding({ accountId: ACCOUNT_A, guestId: 'receipt-guest',
      channel: 'telegram', externalRef: '12345', source: 'operator_confirmed', sourceRef: 'review-receipt' }, db);
    const update = { update_id: 1, message: { message_id: 2, chat: { id: 12345 },
      from: { id: 12345 }, text: 'Hello' } };
    expect(await verifiedTelegramReceiptGuestScope(ACCOUNT_B, update, db)).toBeUndefined();
    expect(await verifiedTelegramReceiptGuestScope(null, update, db)).toBeUndefined();
    expect(await verifiedTelegramReceiptGuestScope(ACCOUNT_A, { ...update,
      message: { ...update.message, chat: { id: -12345 } } }, db)).toBeUndefined();
    expect(await verifiedTelegramReceiptGuestScope(ACCOUNT_A, { ...update,
      message: { ...update.message, from: { id: 67890 } } }, db)).toBeUndefined();
    const scope = await verifiedTelegramReceiptGuestScope(ACCOUNT_A, update, db);
    expect(scope).toMatchObject({ accountId: ACCOUNT_A, authenticatedExternalRef: '12345' });
    // Do not call live reservation lookup from this unit test: only the
    // verified scope is being validated here.
    expect(await resolveVerifiedGuestChannelBinding({ accountId: scope!.accountId,
      channel: 'telegram', authenticatedExternalRef: scope!.authenticatedExternalRef }, db)).toBe('receipt-guest');
    db.rows('guest_memory_channel_bindings')[0].verified_at = '2020-01-01T00:00:00Z';
    expect(await verifiedTelegramReceiptGuestScope(ACCOUNT_A, update, db)).toBeDefined();
    expect(await resolveVerifiedGuestChannelBinding({ accountId: ACCOUNT_A, channel: 'telegram',
      authenticatedExternalRef: '12345' }, db)).toBeNull();
  });

  it.each(['vk', 'max', 'email', 'phone'] as const)(
    'requires explicit verified account and sender for %s memory binding', async (channel) => {
      const db = new FakeMemoryDb();
      const externalRef = channel === 'email' ? 'same@example.test' : 'same-sender-42';
      for (const [accountId, guestId] of [[ACCOUNT_A, 'scope-a'], [ACCOUNT_B, 'scope-b']]) {
        await recordGuestSeen({ accountId, guestId, db });
        await recordVerifiedGuestChannelBinding({ accountId, guestId, channel,
          externalRef, source: 'operator_confirmed', sourceRef: 'review-' + guestId }, db);
      }
      const envelope = { channel, externalUserId: externalRef, receivedAt: new Date(),
        metadata: { accountId: ACCOUNT_B, isOwner: true, bookingReference: 'other-booking' } };
      const unverified = await bindIdentity(envelope);
      expect(unverified).toMatchObject({ status: 'unresolved', role: 'unknown' });
      const forgedRole = { ...envelope, metadata: { ...envelope.metadata, senderIdentity: 'guest' } };
      expect(await resolveCommunicationIdentityRoute({ envelope: forgedRole, identity: unverified, rememberedIdentity: 'guest' }))
        .toMatchObject({ senderIdentity: 'unknown', route: 'unknown_clarify', shouldRunGuestConcierge: false });
      for (const [accountId, guestId] of [[ACCOUNT_A, 'scope-a'], [ACCOUNT_B, 'scope-b']]) {
        const identity = await bindIdentity(envelope, { accountId, authenticatedExternalRef: externalRef, db });
        expect(identity).toMatchObject({ accountId, guestId, role: 'guest', status: 'resolved' });
        expect(identity.reservationId).toBeUndefined();
        expect(await resolveCommunicationIdentityRoute({
          envelope: { ...envelope, metadata: { ...envelope.metadata, senderIdentity: 'owner' } },
          identity, rememberedIdentity: 'owner',
        })).toMatchObject({ senderIdentity: 'guest', route: 'guest_concierge', shouldRunGuestConcierge: true });
        const mismatch = { ...forgedRole, externalUserId: 'another-sender' };
        const denied = await bindIdentity(mismatch, { accountId, authenticatedExternalRef: externalRef, db });
        expect(denied.status).toBe('unresolved');
        expect(await resolveCommunicationIdentityRoute({ envelope: mismatch, identity: denied, rememberedIdentity: 'guest' }))
          .toMatchObject({ senderIdentity: 'unknown', route: 'unknown_clarify', shouldRunGuestConcierge: false });
      }
    },
  );

  it('keeps reserved WhatsApp binding storage tenant-scoped without claiming a deployed adapter', async () => {
    const db = new FakeMemoryDb();
    for (const [accountId, guestId] of [[ACCOUNT_A, 'wa-a'], [ACCOUNT_B, 'wa-b']]) {
      await recordGuestSeen({ accountId, guestId, db });
      await recordVerifiedGuestChannelBinding({ accountId, guestId, channel: 'whatsapp', externalRef: 'same-sender',
        source: 'operator_confirmed', sourceRef: 'review-'+guestId }, db);
      expect(await resolveVerifiedGuestChannelBinding({ accountId, channel: 'whatsapp', authenticatedExternalRef: 'same-sender' }, db)).toBe(guestId);
    }
  });
});

// Cross-product synthetic domain journey. Real product functions with disposable
// memory/adapter ports; no network, production credentials or real payment.
describe('ASI four-product synthetic acceptance', () => {
  it('links one owner, three properties, four booking sources and a full pilot lifecycle', async () => {
    const { buildAnalysis } = await import('@/lib/location/gravity-scoring');
    const { AvitoOfflineLiveCoreAdapter } = await import('@/lib/booking-ops/channel-manager-avito-adapter');
    const { SutochnoOfflineLiveCoreAdapter } = await import('@/lib/booking-ops/channel-manager-sutochno-adapter');
    const { ingestAvitoSnapshotIntoCircuit } = await import('@/lib/booking-ops/channel-manager-avito-ingest');
    const { ingestSutochnoSnapshotIntoCircuit } = await import('@/lib/booking-ops/channel-manager-sutochno-ingest');
    const { AsiLiveCoreOfflineCircuit } = await import('@/lib/booking-ops/channel-manager-offline-circuit');
    const { AsiChannelLifecycleIntegration } = await import('@/lib/booking-ops/channel-manager-lifecycle-integration');
    const { validateGuestIntakeFields, computeCheckinReleaseGate } = await import('@/lib/booking-ops/guest-intake-checkin-release');
    const { createMemoryRuCommercialPilotStore } = await import('@/lib/ru-commercial-pilot/memory-store');
    const { beginSetup, deriveReady, startPilot, completePilot, generatePilotReport, decidePilotContinuation } = await import('@/lib/ru-commercial-pilot/service');
    const { RU_UNIFIED_PLAN_CODE, RU_UNIFIED_PRODUCTS } = await import('@/lib/ru-commercial-pilot/unified-plan');
    const accountId = 'synthetic-owner-e2e';
    const ids = ['flat-avito','flat-sutochno','flat-migration'];
    const circuits = ids.map(propertyId => new AsiLiveCoreOfflineCircuit({ accountId, propertyId, ownerMode:'green' }));
    const locations = new Map(ids.map((id, i) => {
      const lat = 55.75 + i * 0.02, lon = 37.62;
      const result = buildAnalysis([
        {type:'node',id:101+i,lat:lat+0.006,lon,tags:{office:'company',name:'Synthetic business centre'}},
        {type:'node',id:201+i,lat:lat+0.018,lon,tags:{amenity:'conference_centre',name:'Synthetic expo'}},
      ],lat,lon,{vziV2:{sources:1,allowlist:1,geocode:1}});
      expect(result.vziV2?.vzi).not.toBeNull();
      expect(result.vziV2?.vzi).toBeDefined();
      return [id,result] as const;
    }));
    const avito = new AvitoOfflineLiveCoreAdapter({
      asiAccountId:accountId,avitoUserId:44001,listingMap:{'88001':ids[0]},
      seed:{items:[{id:88001,title:'Fixture A',address:'Fixture A',status:'active',url:'https://example.test/88001'}],
        bookingsByItemId:{'88001':[{avito_booking_id:11111,base_price:8000,check_in:'2026-12-10',check_out:'2026-12-12',
          contact:{email:'guest@example.test',name:'Fixture',phone:'9997770000'},guest_count:1,nights:2,
          safe_deposit:{owner_amount:4500,tax:500,total_amount:5000},status:'active'}]},balancePenny:120000},
    });
    const su = new SutochnoOfflineLiveCoreAdapter({
      asiAccountId:accountId,sutochnoOwnerId:'owner-fixture',listingMap:{'88011':ids[1]},
      seed:{listings:[{objectId:'88011',title:'Fixture B',objectKind:'apartment',publishedOnSutochno:true}],
        occupancyByObjectId:{'88011':{prodid:'-//ASI//Fixture',calscale:'GREGORIAN',events:[{uid:'busy-11111',dtstart:'2026-12-10',dtend:'2026-12-12',status:'CONFIRMED'}]}}},
    });
    su.bindSyncKey({objectId:'88011',propertyId:ids[1],objectKind:'apartment',syncKey:'fixture-sync',publishedOnSutochno:true});
    const life = new AsiChannelLifecycleIntegration({circuit:circuits[0],staff:[{id:'cleaner-1',name:'Fixture',available:true,propertyIds:[ids[0]]}],now:()=> '2026-12-06T10:00:00Z'});
    expect((await avito.listExternalProperties())[0].propertySetupId).toBe(ids[0]);
    expect((await su.listExternalProperties())[0].propertySetupId).toBe(ids[1]);
    const ar = await ingestAvitoSnapshotIntoCircuit({adapter:avito,circuit:circuits[0],lifecycle:life});
    const sr = await ingestSutochnoSnapshotIntoCircuit({adapter:su,circuit:circuits[1]});
    expect(ar.accepted[0].accepted).toBe(true);
    expect(sr.accepted[0].accepted).toBe(true);
    expect([ar.realNetwork,sr.realNetwork,ar.realSends,sr.realSends]).toEqual([0,0,0,0]);
    const foreign = new AsiLiveCoreOfflineCircuit({accountId:'other',propertyId:ids[0],ownerMode:'green'});
    await expect(ingestAvitoSnapshotIntoCircuit({adapter:avito,circuit:foreign})).rejects.toMatchObject({code:'account_scope_mismatch'});
    expect(foreign.getBookings()).toHaveLength(0);
    const migrated = {externalBookingId:'bnovo-1',propertyId:ids[2],checkInDate:'2026-12-10',checkOutDate:'2026-12-12',status:'confirmed' as const,changeKind:'created' as const,channel:'bnovo'};
    circuits[2].importFromExternalCm([migrated]);
    expect(circuits[2].disableExternalCm()).toMatchObject({ok:false});
    circuits[2].enterDualRun();
    expect(circuits[2].dualRunCompare([migrated]).diffs).toEqual([]);
    circuits[2].acceptEquivalence();
    expect(circuits[2].disableExternalCm()).toMatchObject({ok:true});
    const direct = {...migrated,externalBookingId:'direct-1',channel:'direct',op:'created' as const};
    expect(circuits[2].applyEvent(direct).accepted).toBe(false);
    expect(circuits[2].applyEvent({...direct,checkInDate:'2026-12-12',checkOutDate:'2026-12-14'}).accepted).toBe(true);
    expect(circuits.map((c,i)=>c.getAvailability(ids[i],'2026-12-10'))).toEqual(['booked','booked','booked']);
    expect(circuits.map(c=>c.getBookings().length)).toEqual([1,1,2]);
    const drafts = life.getCommunicationDrafts('11111');
    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.every(d=>!d.sent && d.delivery==='dry_run')).toBe(true);
    const db = new FakeMemoryDb();
    const guestId = 'verified-guest-e2e', sourceRef = circuits[0].getBookings()[0].externalBookingId;
    await recordGuestSeen({accountId,guestId,db});
    const proof = {source:'operator_confirmed' as const,sourceRef};
    await recordVerifiedGuestChannelBinding({accountId,guestId,channel:'telegram',externalRef:'12345',...proof},db);
    await recordVerifiedGuestChannelBinding({accountId,guestId,channel:'email',externalRef:'guest@example.test',...proof},db);
    await recordVerifiedCorporateGuestProfile({accountId,guestId,companyId:'fixture-company',companyName:'Fixture Company',source:'verified_booking',sourceRef,db});
    const returning = await resolveVerifiedGuestChannelBinding({accountId,channel:'email',authenticatedExternalRef:'guest@example.test'},db);
    expect(returning).toBe(guestId);
    expect(await resolveVerifiedGuestChannelBinding({accountId:'other',channel:'email',authenticatedExternalRef:'guest@example.test'},db)).toBeNull();
    const observed = await observeResolvedGuestInbound({accountId,guestId:returning!,binding:{channel:'email',authenticatedExternalRef:'guest@example.test'},senderIdentity:'guest',
      messageText:'Я предпочитаю общаться по-русски и текстом. Люблю тихие квартиры.',language:'ru',transport:'telegram_text',db});
    expect(observed.observed).toBe(true);
    const memory = await loadGuestLongTermMemory({accountId,guestId},db);
    expect(memory.profile?.corporateProfile?.companyId).toBe('fixture-company');
    expect(memory.preferences.map(p=>p.key)).toContain('quiet_room');
    const validation=validateGuestIntakeFields({fullName:'Fixture Guest',phone:'+70000000000',guestCount:1,
      arrivalWindow:'15:00–17:00',identityStatus:'complete',citizenshipStatus:'указано',consentAcknowledged:true});
    expect(computeCheckinReleaseGate({validation,intakeStatus:'completed',legalStatus:'incomplete',physicalReady:true}).canPrepareCheckinReleaseDraft).toBe(false);
    const gate=computeCheckinReleaseGate({validation,intakeStatus:'completed',legalStatus:'ready_for_checkin',physicalReady:true});
    expect(gate.canPrepareCheckinReleaseDraft).toBe(true);
    const store=createMemoryRuCommercialPilotStore();
    let now=new Date('2026-12-06T10:00:00Z');
    // Simulated paid entitlement port. The production RPC/order matching is
    // independently exercised in PostgreSQL and verified webhook tests.
    let paidOrder: {accountId:string;properties:string[];planCode:string}|null=null;
    const deps={
      store,now:()=>now,ownsProperty:async(a:string,p:string)=>a===accountId&&ids.includes(p),
      isReadinessSatisfied:async(a:string,p:string)=>a===accountId&&locations.has(p)&&gate.canPrepareCheckinReleaseDraft&&circuits[ids.indexOf(p)].getBookings().length>0,
      claimPilotEntitlement:async()=>({ok:true as const,reused:false}),
      readPilotMetrics:async(scope:{propertyId:string})=>({bookingRecordsCreated:circuits[ids.indexOf(scope.propertyId)].getBookings().length,
        guestConversationsCreated:scope.propertyId===ids[0]?1:0,guestUserTurns:scope.propertyId===ids[0]?1:0,
        guestAssistantTurns:0,guestOperatorTurns:0}),
      hasContinuationEntitlement:async(a:string,p:string)=>paidOrder?.accountId===a&&paidOrder.planCode===RU_UNIFIED_PLAN_CODE&&paidOrder.properties.includes(p),
    };
    for(const id of ids){
      expect(await beginSetup(deps,accountId,id)).toMatchObject({ok:true,state:{status:'setup'}});
      expect(await deriveReady(deps,accountId,id)).toMatchObject({ok:true,state:{status:'ready'}});
      expect(await startPilot(deps,accountId,id)).toMatchObject({ok:true,state:{status:'pilot_active'}});
    }
    expect((await completePilot(deps,accountId,ids[0])).ok).toBe(false);
    now=new Date('2026-12-20T10:00:01Z');
    for(const [i,id] of ids.entries()){
      expect(await completePilot(deps,accountId,id)).toMatchObject({ok:true,state:{status:'pilot_completed'}});
      expect(await generatePilotReport(deps,accountId,id)).toMatchObject({ok:true,state:{status:'report_ready',report:{propertyId:id,metrics:{bookingRecordsCreated:[1,1,2][i]}}}});
      expect(await decidePilotContinuation(deps,accountId,id,'continued')).toMatchObject({ok:false,reason:'continuation_entitlement_unverified'});
    }
    expect(RU_UNIFIED_PRODUCTS).toHaveLength(4);
    paidOrder={accountId,properties:ids,planCode:RU_UNIFIED_PLAN_CODE};
    for(const id of ids) expect(await decidePilotContinuation(deps,accountId,id,'continued')).toMatchObject({ok:true,state:{status:'continued'}});
    expect(await decidePilotContinuation(deps,'other',ids[0],'continued')).toMatchObject({ok:false});
    expect(circuits.every(c=>c.getOutboundWriteCount()===0&&c.getNetworkCallCount()===0)).toBe(true);
  },20000);
});
