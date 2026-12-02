import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  disablePgAuthRateLimitForTests,
  resetAuthRateLimitForTests,
  reserveAuthAttempt,
} from '@/lib/auth/rate-limit';
import { generateRawAuthToken } from '@/lib/auth/email-tokens';
import { resolveGoogleSignIn, linkGoogleToSessionUser } from '@/lib/auth/google-oauth';
import { listAuthLoginProviders } from '@/lib/auth/oauth-providers';

const rows = vi.hoisted(() => ({ users: [] as Record<string, unknown>[], identities: [] as Record<string, unknown>[] }));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from(table: string) {
      let action = 'select';
      let payload: Record<string, unknown>[] = [];
      const filters: ((r: Record<string, unknown>) => boolean)[] = [];
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => { filters.push((r) => r[key] === value); return query; },
        is: (key: string, value: unknown) => { filters.push((r) => r[key] === value); return query; },
        order: () => query,
        insert: (value: unknown) => { action = 'insert'; payload = Array.isArray(value) ? value : [value as Record<string, unknown>]; return query; },
        update: (value: unknown) => { action = 'update'; payload = [value as Record<string, unknown>]; return query; },
        maybeSingle: async () => execute(true),
        single: async () => execute(true),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(execute(false)).then(resolve, reject),
      };
      function tableRows() {
        if (table === 'auth_identities') return rows.identities;
        return rows.users;
      }
      function execute(single: boolean) {
        const dataRows = tableRows();
        let selected = dataRows.filter((row) => filters.every((f) => f(row)));
        if (action === 'insert') {
          for (const item of payload) {
            const row = { id: `${table}-${dataRows.length + 1}`, ...item };
            dataRows.push(row);
            selected.push(row);
          }
        } else if (action === 'update') {
          selected.forEach((row) => Object.assign(row, payload[0]));
        }
        return { data: single ? selected[0] ?? null : selected, error: null };
      }
      return query;
    },
  },
}));

describe('auth security helpers', () => {
  beforeEach(() => {
    rows.users = [];
    rows.identities = [];
    resetAuthRateLimitForTests();
    disablePgAuthRateLimitForTests();
  });

  it('rate limits repeated auth actions', async () => {
    for (let i = 0; i < 8; i++) expect((await reserveAuthAttempt('signup', 'a@example.test')).allowed).toBe(true);
    const blocked = await reserveAuthAttempt('signup', 'a@example.test');
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('generates one-time raw tokens of sufficient entropy', () => {
    const a = generateRawAuthToken();
    const b = generateRawAuthToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(30);
  });

  it('does not login Google users into existing password accounts by email', async () => {
    rows.users.push({
      id: 'user-1',
      email: 'owner@example.test',
      password_hash: 'hash',
      email_verified_at: new Date().toISOString(),
      session_generation: 1,
    });
    const result = await resolveGoogleSignIn({
      sub: 'google-sub-1',
      email: 'owner@example.test',
      emailVerified: true,
    });
    expect(result.status).toBe('link_required');
  });

  it('creates user and identity for new Google accounts', async () => {
    const result = await resolveGoogleSignIn({
      sub: 'google-sub-new',
      email: 'new@example.test',
      emailVerified: true,
    });
    expect(result.status).toBe('login');
    expect(rows.identities).toHaveLength(1);
    expect(rows.identities[0].provider_subject).toBe('google-sub-new');
  });

  it('links Google explicitly to an authenticated user', async () => {
    rows.users.push({ id: 'user-A', email: 'a@example.test', password_hash: 'h', session_generation: 1 });
    const link = await linkGoogleToSessionUser('user-A', {
      sub: 'google-sub-link',
      email: 'a@example.test',
      emailVerified: true,
    });
    expect(link.ok).toBe(true);
    expect(rows.identities[0].user_id).toBe('user-A');
  });

  it('exposes Yandex and VK login providers as disabled scaffolds', () => {
    const providers = listAuthLoginProviders();
    expect(providers.map((p) => p.id)).toEqual(['google', 'yandex', 'vk']);
    expect(providers.find((p) => p.id === 'yandex')?.enabled).toBe(false);
    expect(providers.find((p) => p.id === 'vk')?.enabled).toBe(false);
  });
});