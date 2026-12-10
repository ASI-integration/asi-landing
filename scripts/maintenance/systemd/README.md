# COM-01 guest memory retention

PostgreSQL 17+ only. Apply the approved guest-memory migrations before activation.
For Supabase with pg_cron installed, the existing migration
`20261205230000_com01_guest_memory_retention.sql` owns the nightly job. Verify the
scheduled execution role and counts; do not activate the systemd path for that DB.

For plain PostgreSQL, the product owner provisions `/etc/asi-product/database.env`
containing only `DATABASE_URL=postgresql://...` for the explicitly approved target.
Use a dedicated maintenance login permitted to SET ROLE to the existing `service_role`
with BYPASSRLS; no privilege grants are made by this runner. Install Python 3 and a
PostgreSQL 17+ libpq/psql client. Remote connections require `sslmode=verify-full`
(default) and trusted CA (`sslrootcert=system` or an absolute CA path); explicitly
configured loopback fixtures may use `sslmode=disable`. Other URI options are rejected.
Use a private directory and file readable only by the maintenance service account.
On one.com, the empty product directory is root:administrator mode 0710 (traverse
only for the dedicated administrator group), database.env is administrator-owned
0600. Existing unrelated secrets must not be made group-readable.
No database URL is passed as a process argument or printed. Only aggregate counts or a
sanitized failure are logged.

Install the runner to `~/.local/libexec/asi-guest-memory-expire` and both unit files to
`~/.config/systemd/user`, then daemon-reload. The existing timer skips its service if
`/etc/asi-product/database.env` is absent or empty. Do not populate the file or start the service
until the exact target is approved and migration/role/retention tested on disposable staging.
The runner refuses missing migrations, older PG, duplicate pg_cron scheduling and
concurrent runs; function and cutoff unchanged. No bookings or contacts are part of it.
Inspect `journalctl --user -u asi-guest-memory-expire.service` and
`systemctl --user list-timers`; verify a successful scheduled run before production.
