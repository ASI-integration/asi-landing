# LAUNCH-01 — technical acceptance, 2026-12-06

Scope: offline/local release candidate for the four-product unified RU subscription.
No provider access, deployment, production migration, charge or Engine restart
is authorized by this acceptance.

## Cabinet workflow

- Existing registration and session remain the entry point. The first property
  retains its existing identifier. Additional properties use account-scoped
  UUID slots and deterministic property IDs; drafts, passports, tasks, reports
  and pilot states remain separate.
- Per-property choice covers Avito, Sutochno, Yandex Travel, Ostrovok, Ozon Travel,
  Bnovo, RealtyCalendar, TravelLine and direct bookings. Direct bookings do not
  consume OTA quota. The last three external managers are transitional sources.
- Operator-approved normalized exports enter the existing import-runs API
  through run_reviewed_rental_import. The operator supplies property, source,
  provider account reference, external object ID and normalized snapshot.
  The server resolves canonical account/property, validates the snapshot and
  binds a source-aware connection; it calls the existing Live Core import.
  This is not a native OTA API, credential provisioning or self-service file
  upload UI.
- The owner pilot actions use the canonical commercial lifecycle. Operational
  readiness and current reviewed imports for selected external sources are
  required to start. Failed evidence reads are not treated as clean imports.
  Existing communication and operational policy gates remain in force.
- Reports are generated on demand after the full 14-day window. They are
  per-property and link to the billing cabinet. Report timing is tested with
  an injected clock, not a 14-day real runtime trial. Automatic report
  scheduling and real autonomous operations are not evidenced by this run.

## Unified commercial contract

Plan: asi_global_unified_v1. Server configuration:
ASI_RU_UNIFIED_AMOUNT_MINOR and ASI_RU_UNIFIED_PERIOD_DAYS (1–366).
No real price or period was assigned in the environment. The local order is
for an explicitly selected, owned set of properties with valid reports;
the configured amount covers that agreed set. Owner-only order preparation
requires current legal acceptance. One pending order per account is allowed
by the preparation contract; matching requests are idempotent. Renewal uses
the same active portfolio. Portfolio changes during the paid window, pending
order changes, cancellation/refunds and automatic charging are not implemented
as self-service flows.

The preparation RPC persists an unbound pending order without activating paid
access. A separate service-only binding RPC requires the real provider payment
ID and exact order/account/amount/currency. There is no live checkout caller
for this RPC in this candidate. Verified settlement extends the paid period
from the later of current time or the end of matching existing coverage.
Account and order locks prevent duplicate extension. Replay is idempotent.
Legacy already-bound orders retain their earlier timestamp contract.
Existing legacy payment flows need separate production release review.
The unified acquiring endpoint remains disabled (503).

## Evidence and limits

- Targeted suite: 189/189 tests, 16 files, Node TCP blocked. Includes repeated
  existing linked three-property/four-product synthetic domain journey,
  separate actual registration/cabinet route test with three properties,
  owner action lifecycle, reviewed import service and order route tests.
  Database/transport ports are mocked where stated by the tests. This is
  not a full browser-to-production E2E or proof of a real 14-day unattended run.
- Disposable PostgreSQL 17.11: four actual migration files applied to a minimal
  account/property fixture. LAUNCH_SQL_PASS. Tested pending-order idempotence,
  isolation, payment binding, unchanged paid time on early renewal, replay
  and service-only grants. Fixture removed. Full production schema/permissions
  and deployment/rollback compatibility remain release acceptance gates.
- TypeScript typecheck and diff check passed after correcting the test mock
  to match the real cabinet response.

## Production gates (separate from offline checklist)

1. Owner approval of price, billing period and portfolio rules. Approve secure
   provider checkout creation/binding and live settlement/revocation tests
   before enabling acquiring.
2. Full-schema staging migration and browser acceptance, backup/rollback
   rehearsal, real runtime readiness, channel identity, retention target and
   operational exception handling.
3. Official partner scopes and actual live read/write acceptance for all five
   OTA candidates. Require native wire mapping where not yet approved,
   source freshness, and the single-writer transport fence before publication.
4. Production deployment, live send/write admission and actual autonomous pilot
   activation require separate approval. This candidate does not grant them.
