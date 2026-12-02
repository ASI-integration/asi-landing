/**
 * Disposable-DB acceptance for global auth migration (offline-safe: skips when URL unset).
 * Set ASI_DISPOSABLE_POSTGRES_URL=postgresql://...@127.0.0.1:5432/asi_recovery_test
 */
import { randomUUID } from 'node:crypto';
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

describe('global auth disposable PostgreSQL acceptance', () => {
  it('fails closed when CI requires disposable Postgres and it is unavailable', () => {
    if (ci || address) expect(isolated, 'never use shared/staging/production DB').toBe(true);
  });

  it('applies migration, grants service_role, and enforces RLS for anon', async () => {
    if (!isolated) {
      expect(ci).toBe(false);
      return;
    }
    const { Client } = await import('pg');
    const db = new Client({ connectionString: address, connectionTimeoutMillis: 8000 });
    await db.connect();
    const prefix = `auth_e2e_${randomUUID().slice(0, 8)}`;
    let open = false;
    try {
      await db.query('BEGIN');
      open = true;
      await db.query(`DO $r$ BEGIN
        IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $r$`);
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
          has_table_privilege('service_role', 'public.auth_email_tokens', 'INSERT') AS tokens_insert`,
      );
      expect(grants.rows[0].identities_insert).toBe(true);
      expect(grants.rows[0].tokens_insert).toBe(true);
      await db.query('SET ROLE anon');
      await expect(
        db.query(`INSERT INTO public.auth_email_tokens (user_id, purpose, token_hash, expires_at)
          VALUES ($1, 'verify_email', 'abc', now() + interval '1 hour')`, [userId]),
      ).rejects.toThrow();
      await db.query('RESET ROLE');
      console.log(
        `GLOBAL_AUTH_DISPOSABLE_PG_PROOF ${JSON.stringify({
          prefix,
          migration: '20261202163000_global_auth_registration_v1.sql',
          serviceRoleGrants: true,
          anonDenied: true,
        })}`,
      );
    } finally {
      if (open) {
        await db.query('ROLLBACK');
      }
      await db.end();
    }
  });
});