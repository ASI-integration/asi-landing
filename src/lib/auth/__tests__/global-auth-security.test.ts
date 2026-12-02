import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveGoogleSignIn, linkGoogleToSessionUser } from '@/lib/auth/google-oauth';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { authDebugSyntheticPathsEnabled } from '@/lib/auth/access-policy';
import { shouldSuppressTelegramOutbound } from '@/lib/communication/telegram-outbound-safe-mode';
import { GET as verifyEmailGet } from '@/app/api/auth/verify-email/route';
import { rejectCrossSiteAuthMutation } from '@/lib/auth/post-origin-guard';

const rows = vi.hoisted(() => ({ users: [] as Record<string, unknown>[], identities: [] as Record<string, unknown>[] }));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from(table: string) {
      let action = 'select';
      let payload: Record<string, unknown>[] = [];
      const filters: ((r: Record<string, unknown>) => boolean)[] = [];
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          filters.push((r) => r[key] === value);
          return query;
        },
        is: (key: string, value: unknown) => {
          filters.push((r) => r[key] === value);
          return query;
        },
        order: () => query,
        insert: (value: unknown) => {
          action = 'insert';
          payload = Array.isArray(value) ? value : [value as Record<string, unknown>];
          return query;
        },
        update: (value: unknown) => {
          action = 'update';
          payload = [value as Record<string, unknown>];
          return query;
        },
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

const sessionState = vi.hoisted(() => ({
  session: { userId: 'u1', email: 'a@example.test', destroy: vi.fn() },
  validated: null as null | {
    user: { id: string; email: string; email_verified_at: string | null; session_generation: number };
    emailVerified: boolean;
    fullAccess: boolean;
    sessionGeneration: number;
  },
}));

vi.mock('@/lib/auth', () => ({
  getSession: async () => sessionState.session,
  isSessionSecretConfigured: () => true,
}));

vi.mock('@/lib/auth/credentials', () => ({
  validateSessionUser: async () => sessionState.validated,
}));

describe('global auth security remediations', () => {
  beforeEach(() => {
    rows.users = [];
    rows.identities = [];
    sessionState.validated = null;
    vi.unstubAllEnvs();
  });

  it('does not expose synthetic verify paths without explicit debug env', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(authDebugSyntheticPathsEnabled()).toBe(false);
    vi.stubEnv('ASI_AUTH_DEBUG_SYNTHETIC_PATHS', 'YES');
    expect(authDebugSyntheticPathsEnabled()).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    expect(authDebugSyntheticPathsEnabled()).toBe(false);
  });

  it('suppresses Telegram when ASI_SYNTHETIC_NO_SEND=YES', () => {
    vi.stubEnv('ASI_SYNTHETIC_NO_SEND', 'YES');
    expect(shouldSuppressTelegramOutbound('931919812', { syntheticInbound: false })).toBe(true);
  });

  it('blocks cross-site auth JSON mutations', () => {
    const blocked = rejectCrossSiteAuthMutation(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
      }),
    );
    expect(blocked?.status).toBe(403);
    const allowed = rejectCrossSiteAuthMutation(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { Origin: 'http://localhost', 'Sec-Fetch-Site': 'same-origin' },
      }),
    );
    expect(allowed).toBeNull();
  });

  it('rejects verify-email GET to avoid prefetch token burn', async () => {
    const res = await verifyEmailGet();
    expect(res.status).toBe(405);
  });

  it('does not verify cabinet email when linking Google with a different address', async () => {
    rows.users.push({
      id: 'user-A',
      email: 'cabinet@example.test',
      password_hash: 'h',
      email_verified_at: null,
      session_generation: 1,
    });
    const link = await linkGoogleToSessionUser('user-A', {
      sub: 'google-sub-other',
      email: 'other@example.test',
      emailVerified: true,
    });
    expect(link.ok).toBe(true);
    expect(rows.users[0].email_verified_at).toBeFalsy();
  });

  it('requires verified email for cabinet APIs by default', async () => {
    sessionState.validated = {
      user: {
        id: 'u1',
        email: 'a@example.test',
        email_verified_at: null,
        session_generation: 1,
      },
      emailVerified: false,
      fullAccess: false,
      sessionGeneration: 1,
    };
    const denied = await requireCabinetSession();
    expect('error' in denied).toBe(true);
    if ('error' in denied) {
      expect(denied.error.status).toBe(403);
    }
    const allowed = await requireCabinetSession({ requireVerifiedEmail: false });
    expect('error' in allowed).toBe(false);
  });
});