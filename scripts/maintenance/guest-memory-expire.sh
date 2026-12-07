#!/usr/bin/env bash
# Explicitly configured product database only. Never infer a live target.
set -euo pipefail
export PATH=/usr/bin:/bin
exec /usr/bin/python3 - <<'PY'
import ipaddress
import json
import os
import re
import subprocess
import sys
from urllib.parse import urlsplit, parse_qsl, unquote

SQL = '''BEGIN;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
 IF current_setting('server_version_num')::integer < 170000 THEN
   RAISE EXCEPTION 'guest retention requires PostgreSQL 17+';
 END IF;
 IF EXISTS (SELECT 1 FROM pg_extension WHERE extname='pg_cron') THEN
   RAISE EXCEPTION 'pg_cron present; use migration-owned schedule';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role' AND rolbypassrls) THEN
   RAISE EXCEPTION 'retention requires the existing trusted service_role BYPASSRLS contract';
 END IF;
 IF to_regprocedure('asi_guest_maintenance.expire_guest_memory()') IS NULL THEN
   RAISE EXCEPTION 'guest retention migration missing';
 END IF;
 IF NOT pg_try_advisory_xact_lock(194128612,24) THEN
   RAISE EXCEPTION 'guest retention already running';
 END IF;
END $$;
SET LOCAL ROLE service_role;
SELECT asi_guest_maintenance.expire_guest_memory();
COMMIT;
'''

def connection_environment(raw):
    if not raw or any(c in raw for c in ('\r', '\n', '\x00')):
        raise ValueError('invalid_database_url')
    u = urlsplit(raw)
    host = u.hostname or ''
    db = unquote(u.path[1:])
    user = unquote(u.username or '')
    password = unquote(u.password or '')
    if u.scheme not in ('postgresql', 'postgres') or not host or u.fragment or not u.path.startswith('/'):
        raise ValueError('invalid_database_url')
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}', db) or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', user):
        raise ValueError('invalid_database_identity')
    if not password or any(c in password for c in ('\r', '\n', '\x00')):
        raise ValueError('invalid_database_password')
    if not re.fullmatch(r'[A-Za-z0-9.:-]+', host):
        raise ValueError('invalid_database_host')
    params = parse_qsl(u.query, strict_parsing=True)
    if len(dict(params)) != len(params) or any(k not in ('sslmode', 'sslrootcert') for k, _ in params):
        raise ValueError('unsupported_database_url_options')
    options = dict(params)
    try:
        loopback = ipaddress.ip_address(host).is_loopback
    except ValueError:
        loopback = host == 'localhost'
    mode = options.get('sslmode', 'verify-full')
    if mode != 'verify-full' and not (loopback and mode == 'disable'):
        raise ValueError('database_tls_verification_required')
    cert = options.get('sslrootcert', 'system')
    if cert != 'system' and (not cert.startswith('/') or any(c in cert for c in ('\r', '\n', '\x00'))):
        raise ValueError('invalid_database_root_certificate')
    return {'PATH':'/usr/bin:/bin','LANG':'C','PGHOST':host,'PGPORT':str(u.port or 5432),
            'PGDATABASE':db,'PGUSER':user,'PGPASSWORD':password,'PGSSLMODE':mode,
            'PGSSLROOTCERT':cert,'PGCONNECT_TIMEOUT':'5','PGAPPNAME':'asi-guest-memory-expire'}

try:
    # No URL/password in arguments, output, or inherited application environment.
    env = connection_environment(os.environ.get('DATABASE_URL', ''))
    p = subprocess.run(['/usr/bin/psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-w'],
                       input=SQL, text=True, capture_output=True, timeout=140, env=env)
    if p.returncode:
        raise RuntimeError('database_execution_failed')
    counts = json.loads(p.stdout.strip())
    if not isinstance(counts, dict) or set(counts) != {'bindings','preferences','events','profiles','corporate','stays'} or any(type(v) is not int or v < 0 for v in counts.values()):
        raise RuntimeError('invalid_retention_result')
    print('GUEST_MEMORY_RETENTION_COUNTS=' + json.dumps(counts, sort_keys=True))
except (ValueError, RuntimeError, OSError, subprocess.SubprocessError):
    # libpq diagnostics may include connection metadata; never log raw diagnostics.
    print('GUEST_MEMORY_RETENTION_FAILED: check configured target, TLS, psql, migration, role and scheduler', file=sys.stderr)
    sys.exit(1)
PY
