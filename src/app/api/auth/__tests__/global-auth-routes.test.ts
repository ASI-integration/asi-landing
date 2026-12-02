import { beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { disablePgAuthRateLimitForTests, resetAuthRateLimitForTests } from '@/lib/auth/rate-limit';

const state = vi.hoisted(() => ({
  users: [] as Record<string, unknown>[],
  tokens: [] as Record<string, unknown>[],
  session: {
    userId: '',
    email: '',
    sessionGeneration: 1,
    save: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
  },
}));

vi.mock('@/lib/getIsRuHost', () => ({ getIsRuHost: async () => true }));
vi.mock('@/lib/accounts', () => ({ ensureAccountForUser: vi.fn(async () => {}) }));
vi.mock('@/lib/telegram', () => ({ sendTelegramMessage: vi.fn(async () => {}) }));
vi.mock('@/lib/auth', () => ({
  getSession: async () => state.session,
  isSessionSecretConfigured: () => true,
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc(fn: string, params: Record<string, unknown>) {
      if (fn === 'auth_reset_password_atomic') {
        const tokenHash = String(params.p_token_hash || '');
        const token = state.tokens.find(
          (t) => t.token_hash === tokenHash && !t.used_at,
        );
        if (!token) return Promise.resolve({ data: [], error: null });
        token.used_at = new Date().toISOString();
        const user = state.users.find((u) => u.id === token.user_id);
        if (!user) return Promise.resolve({ data: [], error: null });
        user.password_hash = params.p_password_hash;
        user.session_generation = Number(user.session_generation ?? 1) + 1;
        return Promise.resolve({
          data: [{ user_id: user.id, new_generation: user.session_generation }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
    from(table: string) {
      let action = 'select';
      let payload: Record<string, unknown>[] = [];
      const filters: ((r: Record<string, unknown>) => boolean)[] = [];
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => { filters.push((r) => r[key] === value); return query; },
        is: (key: string, value: unknown) => { filters.push((r) => r[key] === value); return query; },
        insert: (value: unknown) => { action = 'insert'; payload = Array.isArray(value) ? value : [value as Record<string, unknown>]; return query; },
        update: (value: unknown) => { action = 'update'; payload = [value as Record<string, unknown>]; return query; },
        delete: () => query,
        maybeSingle: async () => run(true),
        single: async () => run(true),
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(run(false)).then(resolve, reject),
      };
      const store = () => (table === 'auth_email_tokens' ? state.tokens : state.users);
      function run(single: boolean) {
        const rows = store();
        let selected = rows.filter((row) => filters.every((f) => f(row)));
        if (action === 'insert') {
          for (const item of payload) {
            const row = { id: `${table}-${rows.length + 1}`, ...item };
            rows.push(row);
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

import { POST as forgotPassword } from '@/app/api/auth/forgot-password/route';
import { POST as resetPassword } from '@/app/api/auth/reset-password/route';
import { POST as verifyEmail } from '@/app/api/auth/verify-email/route';
import { createHash } from 'node:crypto';
import { generateRawAuthToken } from '@/lib/auth/email-tokens';

function req(body: unknown, opts?: { crossSite?: boolean }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts?.crossSite) {
    headers.Origin = 'https://evil.example';
    headers['Sec-Fetch-Site'] = 'cross-site';
  } else {
    headers.Origin = 'http://localhost';
    headers['Sec-Fetch-Site'] = 'same-origin';
  }
  return new Request('http://localhost/api/test', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe('global auth HTTP routes', () => {
  beforeEach(() => {
    state.users = [];
    state.tokens = [];
    state.session.userId = '';
    resetAuthRateLimitForTests();
    disablePgAuthRateLimitForTests();
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', 'YES');
  });

  it('forgot-password responds the same for unknown and known emails', async () => {
    state.users.push({ id: 'u1', email: 'known@example.test' });
    const unknown = await forgotPassword(req({ email: 'missing@example.test' }));
    const known = await forgotPassword(req({ email: 'known@example.test' }));
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    const unknownBody = await unknown.json();
    const knownBody = await known.json();
    expect(knownBody.message).toBe(unknownBody.message);
    expect(state.tokens).toHaveLength(1);
  });

  it('consumes reset tokens once and bumps session generation', async () => {
    const raw = generateRawAuthToken();
    state.users.push({
      id: 'u1',
      email: 'known@example.test',
      password_hash: 'old',
      session_generation: 1,
    });
    state.tokens.push({
      id: 't1',
      user_id: 'u1',
      purpose: 'reset_password',
      token_hash: createHash('sha256').update(raw).digest('hex'),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      used_at: null,
    });
    const ok = await resetPassword(req({ token: raw, password: 'new-password-1' }));
    expect(ok.status).toBe(200);
    expect(state.tokens[0].used_at).toBeTruthy();
    expect(Number(state.users[0].session_generation)).toBeGreaterThan(1);
    expect(await bcrypt.compare('new-password-1', state.users[0].password_hash as string)).toBe(true);
    const replay = await resetPassword(req({ token: raw, password: 'another-password-2' }));
    expect(replay.status).toBe(400);
  });

  it('rejects cross-site password reset attempts', async () => {
    const res = await resetPassword(req({ token: 'x', password: 'long-password' }, { crossSite: true }));
    expect(res.status).toBe(403);
  });

  it('marks email verified on one-time token use', async () => {
    const raw = generateRawAuthToken();
    state.users.push({ id: 'u1', email: 'known@example.test', email_verified_at: null, session_generation: 1 });
    state.tokens.push({
      id: 't2',
      user_id: 'u1',
      purpose: 'verify_email',
      token_hash: createHash('sha256').update(raw).digest('hex'),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      used_at: null,
    });
    const res = await verifyEmail(req({ token: raw }));
    expect(res.status).toBe(200);
    expect(state.users[0].email_verified_at).toBeTruthy();
  });
});