# Communications review remediation — 2026-12-07

Scope: `fix/sutochno-review`, parent `facb80dfb203620d4a131cfeecee318c054ac3ee`. No Engine, production, Next.js or layout changes.

## P1 public STT budget
One pre-provisioned owner-only persistent directory (`COMM_PUBLIC_STT_BUDGET_DIR`) shared by all product workers on the host. Eight UTC-day slots, exclusive file creation and fsync before sending a request. Failed calls consume their slot. Absent/insecure directory fails closed. Multi-host deployment requires one shared durable store; do not activate on independent instance-local disks. At the previously quoted tariff, eight full 60-second requests are approximately 2.93 RUB/day, not a guaranteed provider invoice. Provider key cap remains separate. Public voice remains opt-in.

## P1 retention
Existing `20261205230000_com01_guest_memory_retention.sql`, `scripts/maintenance/guest-memory-expire.sh` and `asi-guest-memory-expire.{timer,service}` retained. Installed administrator user units and runner match tracked SHA-256; timer active, next 2026-12-08 03:17 UTC. Target config absent, ConditionResult=no; production deletion NOT verified. Do not select or activate a real database automatically. Existing pg_cron path is alternative, not a duplicate scheduler.

Disposable rootless PostgreSQL 17.11, network none, no host mounts, exact migration, synthetic two-account minimal fixture, service_role execution, transaction rollback: first cleanup counts bindings=2 preferences=1 events=1 profiles=1 corporate=1 stays=1; second all zero. Fresh other-account records, accounts and contacts preserved. Container removed on exit. This is procedure evidence, not live schema/RLS/maintenance proof. Query horizon now applied before limits.

## P2 language and ownership
Whisper request remains language-neutral; response metadata preferred, conservative RU/EN transcript evidence otherwise; unknown public voice prompts clarification. English deterministic checkout and operator preview replies tested. Free-form Russian property notes are not guessed/transliterated. Canonical property/reservation ownership or fresh verified channel binding required at high-level read/observation boundary; operator read/write rechecks canonical owner. Low-level scoped storage functions remain trusted server APIs, with account+guest filtering and composite constraints. No claim of full multilingual acceptance or production RLS verification.

## Evidence
Targeted runs: persistent quota + public demo 11/11; language/demo/cabinet 31/31 (one live test skipped); canonical ownership and operator route 16/16; memory regression 31/31; Telegram voice/fallback 24/24. Public demo tests overlap across runs. Full typecheck exit 0. No new paid provider requests. Source imported into isolated history; origin absent and recorded upstream SHA not found in GitHub ASI-integration/asi-landing. No remote publication without verified ancestry/target.
