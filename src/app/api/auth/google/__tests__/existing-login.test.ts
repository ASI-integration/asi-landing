// Real route, session projection, account resolver and policy. Simulated provider,
// credentials, cookie store and persistence. No real account or database access.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type User = { id: string; email: string; password_hash: string };
type Claims = { email: string; email_verified: boolean; aud: string; sub: string; hd?: string };
type Session = { userId?: string; email?: string; googleOauthState?: string; googleOauthPlan?: string | null;
  googleOauthLoginOnly?: boolean; googleOauthRedirect?: string; save: () => Promise<void> };
const f = vi.hoisted(() => ({
  session: { save: vi.fn(async () => {}) } as Session,
  claims: {} as Claims, users: [] as User[], workspace: true, configured: true,
  verify: vi.fn(), exchange: vi.fn(), write: vi.fn(() => { throw Error('unexpected persistence change'); }),
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/auth', () => ({ getSession: async () => f.session, isSessionSecretConfigured: () => f.configured }));
vi.mock('@/lib/getIsRuHost', () => ({ getIsRuHost: async () => true }));
vi.mock('google-auth-library', () => ({ OAuth2Client: class { verifyIdToken = f.verify; } }));
vi.mock('bcryptjs', () => ({ default: { hash: f.write, compare: async (p: string, h: string) => p === 'fixture-only' && h === 'unchanged' } }));
vi.mock('@/lib/supabase', () => ({ supabase: { from: (table: string) => {
  const match: Record<string, string> = {};
  const read = async () => {
    if (table === 'users') {
      const rows = f.users.filter(u => u.email === match.email);
      return { data: rows.length === 1 ? rows[0] : null, error: rows.length > 1 ? new Error('ambiguous') : null };
    }
    if (table === 'account_members') {
      const id = match.user_id;
      const data = f.workspace && id ? { account_id: 'workspace-' + id, role: 'owner',
        accounts: { id: 'workspace-' + id, plan_code: 'growth', subscription_status: 'active' } } : null;
      return { data, error: null };
    }
    if (table === 'subscriptions' || table === 'ru_commercial_pilot_lifecycle') return { data: null, error: null };
    return f.write();
  };
  const q = { select: () => q, limit: () => q, order: () => q, single: read, maybeSingle: read,
    eq: (key: string, value: string) => { match[key] = value; return q; },
    insert: f.write, upsert: f.write, update: f.write, delete: f.write };
  return q;
} } }));

import { POST as password } from '../../login/route';
import { GET as readSession } from '../../session/route';
import { GET as start } from '../start/route';
import { GET as callback } from '../callback/route';
import { POST as gis } from '../route';

const origin = 'https://app.lab.invalid';
const email = 'owner@workspace.invalid';
const account = { id: 'existing', email, password_hash: 'unchanged' };
const client = 'lab-client.invalid';
function post(data: object) {
  return new Request(origin + '/api/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}
function destination(response: Response) {
  expect(response.status).toBe(307);
  return new URL(response.headers.get('location')!);
}
const begin = (target = '/dashboard') => start(new Request(origin + '/api/auth/google/start?intent=login&plan=small&redirect=' + encodeURIComponent(target)));
async function oauth() {
  const url = destination(await begin());
  expect(url.origin).toBe('https://accounts.google.com');
  expect(url.searchParams.get('redirect_uri')).toBe(origin + '/api/auth/google/callback');
  const state = url.searchParams.get('state');
  expect(state).toBeTruthy();
  expect(f.session.googleOauthState).toBe(state);
  expect(f.session.googleOauthLoginOnly).toBe(true);
  expect(f.session.googleOauthPlan).toBeNull();
  return new Request(origin + '/api/auth/google/callback?code=lab&state=' + state);
}
const signin = () => gis(post({ idToken: 'test-only', intent: 'login', plan: 'small' }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  f.session = { save: vi.fn(async () => {}) };
  f.users = [{ ...account }]; f.workspace = true; f.configured = true;
  f.claims = { sub: 'synthetic', aud: client, email: email.toUpperCase(), hd: 'workspace.invalid', email_verified: true };
  f.verify.mockImplementation(async ({ audience, idToken }) => {
    expect(audience).toBe(client); expect(idToken).toBe('test-only');
    return { getPayload: () => f.claims };
  });
  f.exchange.mockImplementation(async (url: string) => {
    expect(url).toBe('https://oauth2.googleapis.com/token');
    return Response.json({ id_token: 'test-only' });
  });
  vi.stubGlobal('fetch', f.exchange);
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin);
  vi.stubEnv('GOOGLE_CLIENT_ID', client);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'lab-placeholder');
});
afterEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  expect(f.write).not.toHaveBeenCalled();
});
describe('Google on /login uses existing accounts only', () => {
  it('preserves the email identity, workspace, plan and non-staff rights across both Google modes and a return to email', async () => {
    const byPassword = () => password(post({ email, password: 'fixture-only' }));
    expect((await byPassword()).status).toBe(200);
    const original = await (await readSession()).json();
    expect(original).toMatchObject({ user: { id: account.id, email }, account: { id: 'workspace-existing', plan_code: 'growth' },
      isCrmOperator: false, isOpsAdmin: false, isDevelopmentOwner: false });
    f.session = { save: vi.fn(async () => {}) };
    const request = await oauth();
    const result = destination(await callback(request));
    expect(result.href).toBe(origin + '/dashboard');
    expect(f.session.googleOauthState).toBeUndefined(); expect(f.session.googleOauthLoginOnly).toBeUndefined();
    expect(await (await readSession()).json()).toEqual(original);
    expect(f.exchange).toHaveBeenCalledOnce();
    f.session = { save: vi.fn(async () => {}) };
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    expect(await (await signin()).json()).toEqual({ ok: true, userId: account.id });
    expect(await (await readSession()).json()).toEqual(original);
    expect((await byPassword()).status).toBe(200);
    expect(await (await readSession()).json()).toEqual(original);
    expect(f.users).toEqual([account]);
  });
  it('accepts a verified Gmail identity repeatedly without writes', async () => {
    f.users[0].email = f.claims.email = 'fixture-owner@gmail.com';
    delete f.claims.hd;
    expect((await signin()).status).toBe(200);
    expect((await signin()).status).toBe(200);
    expect(f.session.userId).toBe(account.id);
    expect(f.users).toHaveLength(1);
  });
  for (const reason of ['unknown user','no workspace','unverified','external mailbox','ambiguous user','no subject','wrong audience','verifier refused']) {
    it('refuses both modes without provisioning or session assignment | ' + reason, async () => {
      if (reason === 'unknown user') f.users = [];
      if (reason === 'no workspace') f.workspace = false;
      if (reason === 'unverified') f.claims.email_verified = false;
      if (reason === 'external mailbox') delete f.claims.hd;
      if (reason === 'ambiguous user') f.users.push({ ...account, id: 'another' });
      if (reason === 'no subject') f.claims.sub = '';
      if (reason === 'wrong audience') f.claims.aud = 'other.invalid';
      if (reason === 'verifier refused') f.verify.mockRejectedValue(new Error('provider rejected'));
      const r = destination(await callback(await oauth()));
      expect(r.pathname).toBe('/login'); expect(r.searchParams.get('google_error')).toBe('login_failed');
      expect(f.session.userId).toBeUndefined();
      expect((await signin()).ok).toBe(false); expect(f.session.userId).toBeUndefined();
    });
  }
  it('keeps state verification and returns cancellation to login', async () => {
    const req = new URL((await oauth()).url);
    req.searchParams.delete('code'); req.searchParams.set('error', 'access_denied');
    expect(destination(await callback(new Request(req))).pathname).toBe('/login');
    expect(f.session.googleOauthState).toBeUndefined();
    const bad = new URL((await oauth()).url);
    bad.searchParams.set('state', 'not-the-issued-state');
    expect(destination(await callback(new Request(bad))).pathname).toBe('/login');
    expect(f.exchange).not.toHaveBeenCalled(); expect(f.session.userId).toBeUndefined();
  });
  it('retains the active identity and never switches workspace silently', async () => {
    f.session.userId = 'previous'; f.session.email = 'previous@workspace.invalid';
    expect(destination(await begin()).href).toBe(origin+'/dashboard');
    expect((await signin()).ok).toBe(false); expect(f.session.userId).toBe('previous');
    expect(f.session.save).not.toHaveBeenCalled();
  });
  it('does not leave the application for a nonlocal return target', async () => {
    await begin('https://elsewhere.invalid');
    expect(f.session.googleOauthRedirect).toBe('/dashboard');
  });
  it('keeps email available when the Google configuration is absent', async () => {
    vi.stubEnv('GOOGLE_CLIENT_SECRET','');
    expect(destination(await begin()).pathname).toBe('/login');
    expect((await password(post({email,password:'fixture-only'}))).status).toBe(200);
    expect(f.verify).not.toHaveBeenCalled();
  });
});
