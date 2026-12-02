/**
 * Disposable-DB acceptance for global auth migration (offline-safe: skips when URL unset).
 * Set ASI_DISPOSABLE_POSTGRES_URL=postgresql://postgres:postgres@127.0.0.1:5432/asi_recovery_test
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ci = process.env.ASI_REQUIRE_DISPOSABLE_PG === '1';
const address = process.env.ASI_DISPOSABLE_POSTGRES_URL || '';
const isolated = (() => {
  try {
    const u = new URL(address);
    return (
      ['postgresql:', 'postgres:'].includes(u.protocol) &&
      ['localhost', '127.0.0.1'].includes(u.hostname) &&
      u.port === '5432' &&
      u.pathname === '/asi_recovery_test' &&
      Boolean(u.username) &&
      !u.search &&
      !u.hash
    );
  } catch {
    return false;
  }
})();

async function ensureSupabaseRoles(db: import('pg').Client): Promise<void> {
  await db.query(`DO $r$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  END $r$`);
}

async function withDisposableDb<T>(fn: (db: import('pg').Client) => Promise<T>): Promise<T> {
  const { Client } = await import('pg');
  const db = new Client({ connectionString: address, connectionTimeoutMillis: 8000 });
  await db.connect();
  let open = false;
  try {
    await db.query('BEGIN');
    open = true;
    return await fn(db);
  } finally {
    if (open) await db.query('ROLLBACK');
    await db.end();
  }
}

describe('global auth disposable PostgreSQL acceptance', () => {
  it('fails closed when CI requires disposable Postgres and it is unavailable', () => {
    if (ci || address) expect(isolated, 'never use shared/staging/production DB').toBe(true);
  });

  it('applies migration, grants service_role, and enforces RLS for anon', async () => {
    if (!isolated) {
      expect(ci).toBe(false);
      return;
    }
  await withDisposableDb(async (db) => {
      const prefix = `auth_e2e_${randomUUID().slice(0, 8)}`;
      await ensureSupabaseRoles(db);
      await db.query(`CREATE TABLE public.users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL,
        password_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      const sql = readFileSync(
        resolve(process.cwd(), 'supabase/migrations/20261202163000_global_auth_registration_v1.sql'),
        'utf8',
      );
      await db.query(sql);
      const userId = randomUUID();
      await db.query(
        `INSERT INTO public.users (id, email, password_hash) VALUES ($1, $2, 'hash')`,
        [userId, `${prefix}@example.test`],
      );
      const cols = await db.query(
        `SELECT email_verified_at, session_generation FROM public.users WHERE id = $1`,
        [userId],
      );
      expect(cols.rows[0].email_verified_at).toBeNull();
      expect(Number(cols.rows[0].session_generation)).toBe(1);
      const grants = await db.query(
        `SELECT
          has_table_privilege('service_role', 'public.auth_identities', 'INSERT') AS identities_insert,
          has_table_privilege('service_role', 'public.auth_email_tokens', 'INSERT') AS tokens_insert,
          has_table_privilege('service_role', 'public.auth_rate_buckets', 'INSERT') AS rate_insert`,
      );
      expect(grants.rows[0].identities_insert).toBe(true);
      expect(grants.rows[0].tokens_insert).toBe(true);
      expect(grants.rows[0].rate_insert).toBe(true);
      await db.query('SAVEPOINT anon_denied');
      await db.query('SET ROLE anon');
      await expect(
        db.query(`INSERT INTO public.auth_email_tokens (user_id, purpose, token_hash, expires_at)
          VALUES ($1, 'verify_email', 'abc', now() + interval '1 hour')`, [userId]),
      ).rejects.toThrow();
      await db.query('ROLLBACK TO SAVEPOINT anon_denied');
      await db.query('RELEASE SAVEPOINT anon_denied');
      console.log(
        `GLOBAL_AUTH_DISPOSABLE_PG_PROOF ${JSON.stringify({
          prefix,
          migration: '20261202163000_global_auth_registration_v1.sql',
          serviceRoleGrants: true,
          anonDenied: true,
        })}`,
      );
    });
  });

  it('enforces Postgres-backed rate buckets with durable counter state', async () => {
    if (!isolated) return;
    await withDisposableDb(async (db) => {
      await ensureSupabaseRoles(db);
      await db.query(`CREATE TABLE IF NOT EXISTS public.users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL,
        password_hash text NOT NULL
      )`);
      const sql = readFileSync(
        resolve(process.cwd(), 'supabase/migrations/20261202163000_global_auth_registration_v1.sql'),
        'utf8',
      );
      await db.query(sql);
      const bucket = `e2e_limit_${randomUUID().slice(0, 8)}`;
      const admit = async () => {
        const { rows } = await db.query(`SELECT allowed FROM public.auth_reserve_rate_limit($1, $2, $3)`, [
          bucket,
          2,
          60,
        ]);
        return Boolean(rows[0]?.allowed);
      };
      expect(await admit()).toBe(true);
      expect(await admit()).toBe(true);
      expect(await admit()).toBe(false);
      const stored = await db.query(`SELECT hit_count FROM public.auth_rate_buckets WHERE bucket_key = $1`, [bucket]);
      expect(Number(stored.rows[0].hit_count)).toBe(3);
      console.log('GLOBAL_AUTH_DISPOSABLE_PG_PROOF', JSON.stringify({ postgresRateLimit: true, bucket }));
    });
  });

  it('resets password atomically and revokes token on collision retry', async () => {
    if (!isolated) return;
    await withDisposableDb(async (db) => {
      await ensureSupabaseRoles(db);
      await db.query(`CREATE TABLE public.users (
        id uuid PRIMARY KEY,
        email text UNIQUE NOT NULL,
        password_hash text NOT NULL,
        email_verified_at timestamptz,
        session_generation bigint NOT NULL DEFAULT 1
      )`);
      const sql = readFileSync(
        resolve(process.cwd(), 'supabase/migrations/20261202163000_global_auth_registration_v1.sql'),
        'utf8',
      );
      await db.query(sql);
      const userId = randomUUID();
      await db.query(
        `INSERT INTO public.users (id, email, password_hash, session_generation) VALUES ($1, $2, 'old', 1)`,
        [userId, `reset_${randomUUID().slice(0, 6)}@example.test`],
      );
      const raw = 'reset-token-e2e-secret-value';
      const hash = createHash('sha256').update(raw).digest('hex');
      await db.query(
        `INSERT INTO public.auth_email_tokens (user_id, purpose, token_hash, expires_at)
         VALUES ($1, 'reset_password', $2, now() + interval '1 hour')`,
        [userId, hash],
      );
      const applied = await db.query(`SELECT user_id, new_generation FROM public.auth_reset_password_atomic($1, $2)`, [
        hash,
        'new-hash',
      ]);
      expect(applied.rows).toHaveLength(1);
      expect(String(applied.rows[0].user_id)).toBe(userId);
      expect(Number(applied.rows[0].new_generation)).toBe(2);
      const replay = await db.query(`SELECT user_id FROM public.auth_reset_password_atomic($1, $2)`, [
        hash,
        'other-hash',
      ]);
      expect(replay.rows).toHaveLength(0);
      const tokenRow = await db.query(`SELECT used_at FROM public.auth_email_tokens WHERE token_hash = $1`, [hash]);
      expect(tokenRow.rows[0].used_at).toBeTruthy();
      const userRow = await db.query(`SELECT password_hash, session_generation FROM public.users WHERE id = $1`, [userId]);
      expect(userRow.rows[0].password_hash).toBe('new-hash');
      expect(Number(userRow.rows[0].session_generation)).toBe(2);
      console.log('GLOBAL_AUTH_DISPOSABLE_PG_PROOF', JSON.stringify({ atomicResetPassword: true, userId }));
    });
  });

  it('keeps legacy Google users unlinked until explicit identity insert', async () => {
    if (!isolated) return;
    await withDisposableDb(async (db) => {
      await ensureSupabaseRoles(db);
      await db.query(`CREATE TABLE public.users (
        id uuid PRIMARY KEY,
        email text UNIQUE NOT NULL,
        password_hash text NOT NULL,
        email_verified_at timestamptz,
        session_generation bigint NOT NULL DEFAULT 1
      )`);
      const sql = readFileSync(
        resolve(process.cwd(), 'supabase/migrations/20261202163000_global_auth_registration_v1.sql'),
        'utf8',
      );
      await db.query(sql);
      const userId = randomUUID();
      const email = `legacy_google_${randomUUID().slice(0, 6)}@example.test`;
      await db.query(
        `INSERT INTO public.users (id, email, password_hash, email_verified_at, session_generation)
         VALUES ($1, $2, 'random-oauth-hash', now(), 1)`,
        [userId, email],
      );
      const identitiesBefore = await db.query(`SELECT count(*)::int AS c FROM public.auth_identities WHERE user_id = $1`, [
        userId,
      ]);
      expect(identitiesBefore.rows[0].c).toBe(0);
      await db.query(
        `INSERT INTO public.auth_identities (user_id, provider, provider_subject, email_at_link_time)
         VALUES ($1, 'google', $2, $3)`,
        [userId, `sub_${randomUUID().slice(0, 8)}`, email],
      );
      const identitiesAfter = await db.query(`SELECT count(*)::int AS c FROM public.auth_identities WHERE user_id = $1`, [
        userId,
      ]);
      expect(identitiesAfter.rows[0].c).toBe(1);
      console.log('GLOBAL_AUTH_DISPOSABLE_PG_PROOF', JSON.stringify({ legacyGoogleExplicitLink: true, userId }));
    });
  });
});