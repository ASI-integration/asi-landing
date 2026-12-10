# ASI Global ? first commercial pilot

Scope: four products, minimum commercial prerequisites. Only verified completed tasks may be checked.

## Техническая готовность ASI

Technical acceptance uses local/offline evidence, not provider production permission.

### ASI Location
- [x] LOC-01: port and verify VZI V2; 50 canonical synthetic cases + 30 additional real-address observations
- [x] LOC-02: validate calculations and data quality on real addresses
- [x] LOC-03: align public score, explanations, UI and PDF

### Guest communications
- [x] COM-01: 24-month guest memory, corporate profiles, verified cross-channel identity (technical Telegram/VK/MAX scope; live provider provisioning and retention target activation pending)
- [x] COM-02: Telegram guest communication acceptance
- [x] COM-03: booking/property context throughout the stay

### Booking management
- [x] BOOK-01: complete pilot booking lifecycle
- [x] BOOK-02: calendar reconciliation, modifications, cancellations, overbooking protection
- [x] BOOK-03: legal readiness, deposit, check-in instructions

### ASI Channel Manager (included in the subscription)
- [x] CM-01: regression acceptance of Avito and Sutochno offline adapters
- [x] CM-02: technical offline provider import adapters and typed connection contracts (8 sources; provider wire/API admission separately tracked)
- [x] CM-03: technical source-aware connections, offline availability/rate/booking reconciliation and durable single-writer handoff protocol (live publication admission remains blocked)

### Minimum launch
- [x] LAUNCH-01: multi-property cabinet onboarding, verified 14-day report, unified order preparation and renewal (technical offline acceptance; live admission pending)

No task is checked merely because code or a historical test file exists.
The technical checklist records offline/contract acceptance only. Linked multi-property synthetic domain acceptance is separate from full browser, production-schema, provider/payment and autonomous runtime acceptance; live release gates remain open.

## Внешние партнёрские допуски OTA

Separate track; does not count towards the thirteen technical checkboxes. All five candidates require provider-issued access, official scope and controlled live acceptance.
- Avito: pending official partner access and current scope.
- Sutochno: pending ASI Channel Manager admission and sync keys.
- Yandex Travel: pending approved integration contract.
- Ostrovok: pending approved integration contract.
- Ozon Travel: pending approved integration contract.
Direct bookings do not consume OTA quota; Bnovo, RealtyCalendar and TravelLine are transitional sources.



## LOC-01 checkpoint (2026-12-05)

- Source: ASI-integration/asi-landing PR #696, engine blob 52b79a631f4adce82838a444e0f63df1c7f7aafa, coefficient blob 8bc8fa5c6e4722ee0bc996a447a9b4996b563b4f.
- Numeric shadow formulas ported unchanged; Location buildAnalysis uses V2 only on explicit internal opt-in. V1 headline and design remain unchanged.
- Original prototype: 12/12 PASS. Canonical 50 synthetic addresses: V2 invariants 50/50 PASS. Integration: 5/5 PASS.
- Legacy matrix: 32/56 PASS, 24 FAIL on original 366b6ec and the candidate; identical per-test status. Existing expectations were not rewritten.
- Additional real-address checks: 0/30 verified. Public Overpass endpoint timed out; the alternate endpoint returned invalid JSON. No invented measurements or empirical calibration.
- Coefficients remain design-only. Full source coverage and measured object scale/significance are not proven.
- LOC-01 stays open; LOC-02/03 and other product tasks have not been started.
- Final typecheck PASS; focused V2 Vitest 55/55 PASS; git diff --check PASS.

## LOC-01/02/03 acceptance (2026-12-05)

- Technical scope verified: 50/50 synthetic V2 cases, 30/30 distinct OSM address replays (15 Moscow, 15 Saint Petersburg) and 1 provenance check. Source extracts dated 2026-11-28.
- Bounded diminishing contributions preserve the first four weights. Real replay range 62-99, 21/30 >=90, no 100 scores; seasonal index 31-69.
- VZI public label, explanation and point/range/insufficient-data semantics are shared by UI, report, print and premium PDF view models. Legacy commercial suitability remains a separate metric.
- Core 14/14 PASS; focused regression 52/52 PASS; typecheck and diff check PASS. Full matrix 113/137 PASS with 24 legacy V1 failures (32/56 legacy cases passed), matching the prior failure count.
- Checked LOC tasks mean technical verification, not empirical occupancy or commercial predictive calibration. Real data coverage is partial, limited to two cities, with no independent repeat-booking or occupancy data. Live provider remains unchanged; no production deployment or browser PDF visual acceptance.
- Detailed source and address results: docs/location-validation/vzi-v2-real-30-2026-12-05.md.

## COM-01 checkpoint (2026-12-05)

- Implemented 24-calendar-month application read horizon, confirmed corporate profiles and account-scoped verified channel-binding storage/API. Invalid canonical account identifiers are rejected rather than normalized.
- Focused verification: 78 passed, 0 failed, 2 disposable PostgreSQL integration cases skipped. Typecheck and diff check passed.
- Earlier comparative expanded run with mocked outbound and blocked Node sockets: baseline 83/155 passed (72 failed), candidate 89/165 passed (76 failed), 8 newly failing and 4 resolved scenarios. The experimental broad fixture edit was reverted. No assertions were relaxed.
- COM-01 remains open: verify the new migration against disposable PostgreSQL, resolve remaining routing regressions, and connect verified inbound account/channel scope through actual adapters. 24-month filtering is not automatic physical deletion of all expired database rows.
- No production migration, outbound delivery or model calls authorized. No Engine or Location changes.

## COM-01 verified server checkpoint (2026-12-05)

- Canon revision 2026-12-04.5 and seven VZI research documents retained locally, SHA-256 verified. Documentation commit f6162c4. Independent Node dependencies installed from lockfile (736 packages); no Engine node_modules link.
- Disposable PostgreSQL 17.11, rootless Podman, network none, private Unix socket, no live database: 4/4 PASS including both previously skipped migration/tenancy tests, rollback clean, container removed. Official image retained for further tests.
- Verified Telegram guest binding uses a server-owned receipt account and matching private chat actor, forwarded through text and voice paths. Expired bindings stay scoped; a verified binding alone cannot grant a reservation. Canonical matching guest, linked chat and property owner must agree.
- Focused tests 97/97 PASS; expanded 98/166 PASS with 68 legacy failures and zero new failing test names relative to the original baseline. The eight prior routing differences are resolved with explicit verified guest fixtures; original assertions unchanged. This is mocked routing acceptance, not live delivery. Full TypeScript check (same tsc command as npm run typecheck) and diff check PASS.
- COM-01 stays open: non-Telegram adapters still lack proven server-owned account/sender scope; automatic physical deletion of expired memory rows is not implemented. Existing legacy routing failures remain. No production migration, outbound message, model call, deployment, or Engine/Location source changes.

## COM-01/02/03 acceptance checkpoint (2026-12-05)

- COM-02 and COM-03 technically accepted in isolated/offline tests. 135/135 Telegram agent scenarios, 19/19 shadow, 16/16 voice, 24/24 lifecycle, 12/12 booking/object context, 15/15 lifecycle runtime boundary. Shadow auditing now follows the actual live decision; protected Wi-Fi/access instructions require verification. No live sends or provider model calls.
- COM-01: 24-month physical retention migration implemented and tested on disposable PostgreSQL 17.11, 5/5 PASS; fresh records and contacts retained, replay safe, client execution denied, rollback clean. Daily pg_cron registration is conditional on an existing pg_cron extension; cron execution was not tested or activated.
- VK/MAX/email/phone account and sender isolation tested via the verified identity boundary. Unscoped channel input cannot authorize a guest/account; email private booking recovery requires a verified scope. WhatsApp is storage-only, not an installed inbound adapter. Verified scope is supported by the email processor but no actual trusted account mapping for non-Telegram provider callbacks was established. Those adapters remain unverified/clarification or operator-review paths, not proven personalized live channels.
- Final profile suites 276/276 PASS; additional runtime 15/15 and re-run of updated memory suite 30/30 PASS (memory suite already counted in 276). PostgreSQL 5/5: 296 distinct checks, no skips. Final full TypeScript check and git diff check PASS. Historical expanded-suite failures outside this selected scope were not re-tested.
- COM-01 remains open for actual provider-owned tenant mappings and confirming the daily cleanup schedule in the intended deployment. No production migration/deployment, no changes to Engine, design, Location or package versions.

## BOOK-01/02/03 acceptance checkpoint (2026-12-05)

- Owner deferred COM-01 deployment-only items (real other-channel provider tenant mappings and pg_cron scheduling) until rollout; no communication code changes in this checkpoint.
- BOOK-01: pilot-core-loop 5/5, golden-path 10/10 PASS on synthetic/mocked single-property acceptance. The core loop fixture now exercises actual lease/pause boundary with a strict local fake DB port, including denied admission. No real client reservation used. BOOK-01 remains open: existing real-booking-intake, reservation-sync and timeline regression failures remain in the broad suite; actual pilot property end-to-end acceptance not yet proven.
- BOOK-02 technically accepted: availability 31/31, channel lifecycle 10/10, offline circuit 23/23, initial sync availability 4/4. Replanning invalidates old physical approval on pre-arrival date changes; cancelled stays cannot grant new access and restore requires fresh readiness. Disposable PostgreSQL 17.11 canonical lock/shared writers 4/4 PASS, no residual fixture DB, isolated container removed. Live OTA acceptance deferred to CM.
- BOOK-03 technically accepted: legal payment 10/10, legal scope 38/38, checkin 33/33, guest legal execution 14/14, instay checkout 39/39; legal readiness no longer sets physical property_ready; access and checkin revalidate the legal/physical guard; failed deposit persistence cannot advance payment gates.
- Broad baseline: 1479/1529 passed, 50 failed. First corrected broad run: 1488/1536 passed, 48 pre-existing failures; 2 resolved, 0 new failing names. Final after the additional calendar/deposit corrections: 422/422 focused checks across 32 suites plus 4/4 real PostgreSQL checks; typecheck and diff check PASS. The entire broad suite was not rerun after these last focused changes. No production writes, real bookings, payments or messages. Engine, Location, Communications source, site design and dependency versions unchanged.

## BOOK-01 and CM-01 targeted acceptance (2026-12-05)

- BOOK-01 technically accepted on the existing synthetic/mocked single-property pilot fixture: pilot core 5/5, golden path 10/10, intake 23/23, reservation sync 6/6, timeline 7/7. Total 51/51. Restored compatibility of three test DB ports with current receipt insert/update, scope, lease and lifecycle upsert contracts. Two scoped review-action tests now assert the existing redacted HOLD/manual-reconciliation contract and no writes. The incomplete-guest test explicitly uses the existing booking reference. Optional downstream dependencies are mocked in reservation sync; the core-loop is mocked in sync/timeline unit suites and tested separately. No production guard or application code changed.
- CM-01 technically accepted: Avito 9/9, Sutochno adapter 10/10, Sutochno contract 7/7; 26/26, no adapter changes. No real OTA connection or writes.
- Final single targeted run: 77/77, 8 suites, no skips. Full TypeScript check and git diff check passed. No broad regression run, per owner instruction.
- BOOK-01 checkmark denotes technical offline acceptance only; the actual client property, real booking and live provider acceptance remain unverified and must be checked at rollout. COM-01 deployment items remain deferred per owner. Engine, Location, Communications, design and package versions untouched; no D: access, live DB, real messages or payments.

## CM-02 targeted checkpoint (2026-12-06)

- Verified five existing suites: live core, initial sync availability, incremental sync, live core acceptance, and access import: 104/104 PASS, no skips. Full TypeScript typecheck and git diff check PASS.
- Tests used existing mock ports with TCP connections blocked in Node; no live provider call, OTA connection, price or availability write. Kernel network namespace creation was unavailable to this user.
- Owner access checklist (request official integration terms, current schemas, sandbox/test property, credential scopes, object/rate mapping, booking read and controlled ARI capabilities, rate limits and admission procedure; do not assume endpoints):
  - Avito: approved STR partner API access, app credentials, account/listing IDs, documented permissions; obtain current provider-issued contract. Official current contract not independently confirmed.
  - Sutochno: approve ASI as Channel Manager, provider-specific synchronization key and object mapping, partner API specification: https://sutochno.ru/help/arendodateli/bronirovanie/channel-manager
  - Yandex Travel: technical intermediary onboarding, Extranet owner ID/property mapping and documented integration approval: https://yandex.ru/support/travel-partners/ru/extranet-managers
  - Ostrovok: Extranet Channel Manager partner admission, hotel/category/rate mapping and official integration contract: https://help.extranet.ostrovok.ru/ru/articles/12821773
  - Ozon Travel: partner agreement, Extranet and Channel Manager admission and integration specification: https://extranet.ozon.ru/
- CM-02 remains open: no official partner credentials/contracts or controlled live synchronization acceptance established. No provider/API capability promoted beyond offline evidence.

## CM-03 targeted checkpoint (2026-12-06)

- Owner's five requested OTA candidates: Avito, Sutochno, Yandex Travel, Ostrovok, Ozon Travel. They are candidates only; direct/corporate bookings are not an OTA, and Bnovo/RealtyCalendar/TravelLine are transitional sources, not extra quota slots.
- Reconciliation, scope contract, live core recovery and offline circuit tests (mocked, Node TCP blocked); observed results:
  Test Files  4 passed (4)
  Tests  103 passed (103)
- TypeScript typecheck and git diff check PASS. No live connectivity or write acceptance.
- Transition checklist: inventory property/rate/channel mappings and existing bookings; take read-only snapshots and reconcile discrepancies; keep existing manager as sole writer while ASI is read-only; agree explicit cutover and freeze outbound writes; verify zero old-manager writes and disconnect its write authority; reconcile bookings/calendar again; only enable ASI writes under separate owner/provider approval; rollback by freezing ASI, reconciling, and only then restoring the original sole writer. Never permit two writers. No cutover performed.
- CM-03 remains open until approved provider connections, availability/rate capability and single-writer cutover are verified for the actual property. Do not equate candidate status or simulated reconciliation with live integration.

## LAUNCH-01 webhook checkpoint (2026-12-06)

- Verified terminal YooKassa notifications with authenticated GET of current payment object, fixed provider origin, no redirects and bounded timeout; reject invalid IDs/status, ignore forwarded IP headers and use API-confirmed object only. Preserve existing durable claim key; reject local payment amount/currency/provider mismatch; disabled and no-send gates remain. No actual provider requests, payments, subscription activations or notifications.
- Official verification guidance: https://yookassa.ru/developers/using-api/webhooks
- Targeted mock-only tests with Node TCP blocked:
  Test Files  2 passed (2)
  Tests  13 passed (13)
- TypeScript typecheck and git diff check PASS.
- Additional provider suite: combined 29/30 PASS; one legacy assertion expects Location-report return URL, while unchanged yookassa-env.ts returns communication-pilot success URL. Factory, provider, env and test files verified identical to the preceding commit. No Location change and no test expectation weakened. The unrelated legacy provider assertion remains failing.
- LAUNCH-01 remains open pending pilot report and continuation/stopping acceptance.

## LAUNCH-01 report and decision checkpoint (2026-12-06)

- Existing RU lifecycle now prepares a scoped 14-day report from exact canonical booking/conversation/message-turn counts, saves the snapshot with the report_ready CAS, and supports explicit stop or continuation with server-confirmed entitlement. No client metrics or entitlement flags trusted; report/decision never creates payment or activates subscription. Existing legal/account/operator checks retained.
- Source-only additive report snapshot migration included, not applied to production. Recorded-row metrics are not a claim of full communications coverage, revenue, occupancy or delivered messages. Actual property report and production DB contract not tested.
- Targeted mock-only tests with Node TCP blocked:
  Test Files  4 passed (4)
  Tests  41 passed (41)
- TypeScript typecheck and git diff check PASS.
- LAUNCH-01 remains open: verified RU paid entitlement mapping for the account/property is not established; real route denies continued until that contract exists. Existing operator API is wired; report UI and disposable migration/metrics query acceptance require additional verification. No payment or production subscription activation, deployment, actual DB changes or external requests.

## LAUNCH-01 cabinet and isolated database checkpoint (2026-12-06)

- Applied original canonical lifecycle and report snapshot migrations in disposable PostgreSQL 17.11, network none, no host ports, pre-existing local image only. Verified RLS/service-only grants, denial of missing report, wrong account/property, missing decision timestamp, valid report CAS and stop; rolled back fixture and removed container.
- Existing authenticated RU session exposes the persisted report only for the server-resolved account and currently owned property; validated lifecycle snapshot is rendered in the existing cabinet, no fabricated metrics. No design redesign or Next.js changes.
- Focused rendering/session/lifecycle/API tests with Node TCP blocked:
  Test Files  4 passed (4)
  Tests  21 passed (21)
- TypeScript typecheck and diff check PASS. SSR component acceptance, not live browser or production acceptance.
- LAUNCH-01 remains open: existing approved YooKassa product is AI communications for one property/month, not a proven full-platform subscription. No approved paid-entitlement source links account/property to a settled payment for the full RU product. International billing and free-pilot entitlement cannot substitute. No activation of payment or subscription, no migration/deploy to production.

## Owner monitoring webhook checkpoint (2026-12-06)

- Existing owner Telegram bot API confirmed valid and private owner chat confirmed. Active webhook is asi-global.ru/api/telegram/webhook; no getUpdates competing receiver, no webhook replacement, no production deployment.
- Added exact owner-only /status, /tasks, /report to existing authenticated, durable-receipt webhook in candidate branch. Server-only ASI_OWNER_TELEGRAM_ID must match both private chat and non-bot sender. ASI_OWNER_MONITOR_ORIGIN accepts only the existing private monitor loopback or tailnet origin. Denied commands never enter the guest/model pipeline. No replay of completed monitor receipt.
- Focused mocked tests, Node TCP blocked:
  Test Files  2 passed (2)
  Tests  34 passed (34)
- TypeScript typecheck and diff check PASS. Actual production command reception, deployment configuration and private monitor reachability from the webhook host are not yet verified.
- Existing Beget cron confirmed it ran and reached one.com; provisioning bot credentials was stopped by client safety review. No test message delivery claimed.

## Beget owner alert acceptance (2026-12-06)

- Owner-approved credential provisioning succeeded on Beget: configuration mode 600, owner root; no credentials recorded here.
- Cron active; periodic state at 07:35 UTC reports one.com reachable; explicit live probe PASS.
- Exactly one owner-authorized test message accepted by Telegram API at 07:38:01 UTC, message ID 669, verified private owner chat. No artificial outage or duplicate test send. Actual outage delivery is not independently exercised.
- Owner command implementation remains candidate-only; production webhook and deployment unchanged. LAUNCH-01 remains open pending verified RU paid entitlement contract.

## Technical final-stage checkpoint: COM-01 and onboarding (2026-12-06)

- Revalidated returning guest identity, account-scoped corporate profiles, 24-calendar-month memory and verified sender/tenant boundaries; no live callbacks or messages. Core memory/foundation tests: 36/36 PASS. Disposable PostgreSQL 17.11 physical retention and tenancy rechecked, container removed.
- Additional seven communication suites: 58/93 PASS, 35 failures (four suites), reproduced before any communication source/test changes. Existing routing assertions not weakened. COM-01 core technical tests are confirmed; task stays open because non-Telegram provider-owned account/sender mappings still lack actual adapter wiring, routing assertions remain failing, and scheduled cleanup deployment must be verified.
- Existing RU owner onboarding now explicitly lists TravelLine, Ostrovok and direct bookings alongside Avito, Sutochno, Yandex Travel, Ozon Travel, Bnovo and RealtyCalendar. Selection is a setup request, not an actual connection. Owner cannot claim sync/activation. Existing operator handoff, legal gate and canonical pilot clock preserved.
- Existing intake still starts with one property; actual multi-property import integration acceptance is not established by this change.
- Focused tests (Node TCP denied), results:
  onboarding:
    Test Files  2 passed (2)
    Tests  29 passed (29)
  pg:
    Test Files  1 passed (1)
    Tests  5 passed (5)
- TypeScript typecheck and diff check PASS. No production migration/deploy, real OTA operations, paid calls or Engine changes.

### LAUNCH-01 — единая подписка (технический срез, 06.12.2026)
- Код продукта asi_global_unified_v1 включает все четыре модуля; кабинет и отключённый маршрут оплаты больше не подставляют цену старого коммуникационного пилота.
- Добавлена серверная привязка предварительно согласованного заказа к аккаунту, объектам, периоду, сумме и ID платежа. Подтверждение ЮKassa — только по верифицированному объекту API, без тестовых платежей, без наследования старой подписки.
- PostgreSQL 17.11, изолированная схема: UNIFIED_SQL_PASS; 60/60 целевых тестов, TypeScript PASS. Миграция не применялась к боевой БД.
- LAUNCH-01 открыт: не согласованы цена/период/условия покрытия, нет выпуска заказов в реальном checkout, возвратов/продления и сквозной приёмки клиентского маршрута нескольких объектов. Реальные платежи отключены.

### Сквозной синтетический сценарий четырёх продуктов (06.12.2026)
- Связанный тест ASI four-product synthetic acceptance: 1 синтетический аккаунт, 3 объекта, 4 брони (Avito, Суточно, Bnovo, direct), оценки Location VZI V2, импорт, календари, отклонённое пересечение, dual-run и запрет преждевременного отключения внешнего CM.
- Подтверждённая привязка Telegram/email и корпоративный профиль гостя, черновики без отправки, проверка юридического/физического gate с синтетическими доказательствами, 14 дней по тестовым часам, отдельные отчёты, отказ продолжения без оплаченного права и успешный переход с имитацией оплаченного заказа на единый продукт.
- Исправлен Avito ingest: отказ при несовпадении аккаунта, отсутствие fallback на объект контура для непривязанных объявлений.
- 4 целевых файла, 73/73 PASS (включая связанный сценарий), TypeScript PASS, real network/outbound writes = 0.
- Это межмодульная синтетическая приёмка доменных функций, НЕ browser/API E2E от регистрации до оплаченного checkout. Хранилище памяти и entitlement port синтетические; проверка PostgreSQL и webhook выполнена отдельно. Не доказаны автоматическое создание нескольких объектов через кабинет, реальные провайдерские привязки, выполнение юр. действий и платёжный checkout.
- Техническая готовность: 9/13 (69.2%); COM-01 (35 падений расширенной маршрутизации, фактическое связывание каналов и периодическая очистка), CM-02/03 (провайдерские реализации и сверка), LAUNCH-01 (многообъектный клиентский маршрут, выдача заказа, тариф/период, возвраты/продление) остаются открытыми. Внешние допуски ведутся отдельно. Не менять статусы только по успешному изолированному тесту.

### Финальный технический проход — проверка и конфигурация тарифа (06.12.2026)
- COM-01: повторный офлайн-прогон 7 профильных файлов: 59/94 PASS, 35 FAIL (27 Telegram routing, 8 Email/VK/phone). Ядро памяти и связанный синтетический сценарий прошли. Проверки не ослаблены; COM-01 открыт. В VK/MAX/phone webhook проверка транспорта не заменяет проверку принадлежности аккаунту и верифицированной личности гостя; Email также требует независимого подтверждения отправителя. Не создавать привязку из metadata или одного заявленного адреса/номера.
- CM-02/03: createOtaQuotaAdapter для Yandex Travel/Ostrovok/Ozon Travel всё ещё возвращает UnavailableLiveCoreAdapter, а Bnovo/RealtyCalendar/TravelLine — transitional foundation. Для готовности к ключам нужны подтверждённые схемы и методы, безопасный транспорт, нормализация и тесты. Отдельно проверять реальное завершение сверки и single-writer cutover, не выдавать заглушки за готовый код.
- LAUNCH-01: единый тариф читает ASI_RU_UNIFIED_AMOUNT_MINOR (целое положительное число копеек за согласованный период) и ASI_RU_UNIFIED_PERIOD_DAYS (1–366). При отсутствии/ошибке конфигурации цена не выводится; исторический тариф не используется. Кабинет и отключённый checkout читают один серверный конфиг. Действующие настройки окружения не изменены; реальная оплата закрыта. Многообъектный клиентский маршрут, выдача заказа и продление остаются открытыми.
- Целевые billing/pilot/webhook проверки:
  Test Files  7 passed (7)
  Tests  77 passed (77)
- TypeScript typecheck PASS; Engine, production DB, OTA и внешние отправки не тронуты. 9/13 технических пунктов; не готово к финальной выкладке.


### COM-01 — диагностика маршрутизации (06.12.2026)
- Baseline 59/94 PASS, 35 failures. Causes are mixed: obsolete role-clarification copy, older onboarding expectations, missing authoritative property facts (knowledge boundary correctly requires review), and genuine routing precedence defects. No blanket expectation rewrite.
- Fixed explicit verified binding denial precedence over sender metadata and remembered role; confirmed scoped guest identity takes precedence over untrusted owner hints. Extended existing VK/MAX/Email/phone binding cases to cover routing after successful/denied/mismatched binding; no additional test count. Updated obsolete greeting literals in two tests without removing keyboard or no-autopilot assertions.
- Same seven files, Node TCP blocked: 61/94 PASS; 33 FAIL. TypeScript PASS, diff check PASS.
- COM-01 remains open unless all checks and verified provider-account bindings/retention scheduling are accepted. No live bindings, external sends or production changes.


### COM-01 — повторная узкая приёмка (06.12.2026)
- Previous verified commit 2eac0c2, typecheck PASS (61/94).
- Remaining causes: legacy channel fixtures declared a resolved guest without owner account; old owner onboarding assertions expect pre-channel-manager wizard; identity cache shared across fixture cases; genuine role conflict and provenance scope defects.
- Updated Email/VK/phone fixtures to require explicit server-side account and authenticated sender, no invented reservation; strengthened phone wrong-account and private Telegram callback mismatch negative controls. Added independent account/guest checks in knowledge provenance. Unknown greetings offer role selection, mixed role/query text is retained, and explicit guest turns during onboarding ask for confirmation. Urgent access without verified property retains operator handoff, no secrets. Owner support request cannot be collected as wizard city. Ordinary onboarding starts with channel-manager choice, not artificial operator review. No provider binding or production acceptance is inferred.
- Same 94 tests with Node TCP blocked: 87/94 PASS; 7 FAIL; TypeScript and diff check PASS. No regression among original 59 passing cases. Other modules and Engine unchanged.
- COM-01 remains open unless all assertions and verified provider account/sender integration plus retention acceptance are confirmed. No live sends, production changes, or model calls authorized.

### COM-01 — завершение профильной приёмки маршрутизации (06.12.2026)
- 94/94 PASS, seven files, Node TCP blocked; Telegram routing 33/33; TypeScript typecheck and diff check PASS.
- All seven remaining routing failures resolved. Local restaurant guidance explicitly contains no verified address and discloses no object facts; guest role selection does not authorize tenant CRM records.
- Private-chat check-in and lookup-by-name use a pending operator review, match actor/chat/account and stage, never auto-match by name, never read or reveal reservation secrets; minimal supplied lookup fields are held in the existing operator review, without inferring an account or property. No general handoff unlock. Production operator visibility and delivery of this intake are not independently exercised.
- Existing channel-manager-first onboarding fixture now completes the required selection and city step before entering the address. A crib availability request stays behind the provenance review rather than the old broad autopilot.
- Profile routing acceptance is complete; no tests skipped/deleted. COM-01 overall remains open pending proof of non-Telegram authenticated provider-account/sender integration and retention scheduling. Those are distinct technical acceptance criteria already recorded above and were outside this seven-case pass. No real bindings, sends, production rollout or Engine changes.


### COM-01 — завершающая техническая приёмка VK/MAX и retention (06.12.2026)
- Per owner-defined final technical acceptance scope: original 94/94 plus webhook/voice checks, total 118/118 across 11 files; TypeScript typecheck PASS and git diff check PASS.
- VK verifies callback secret and exact configured VK_GROUP_ID, private peer equals authenticated sender. MAX verifies webhook secret, explicit non-bot sender and dialog recipient, rejects conflicting chat aliases and group/channel events. MAX audio path carries the same scope before download/transcription and into processMessage. Server-only ASI_VK_ACCOUNT_ID / ASI_MAX_ACCOUNT_ID bind dedicated provider credentials to one owner account each. Existing verified guest binding lookup is account-scoped, denies missing/expired bindings; no global identity fallback. Untrusted payload account metadata cannot choose tenant.
- Provider configuration must be provisioned during release: do not assign a shared public bot to one customer's account. Shared-bot multi-tenant routing is not provided by this dedicated credential contract. Email/phone domain tests remain green; actual phone-support caller path still does not supply verified scope and consequently fails closed. No claim of live identity integration for those channels; further authenticated provider wiring is outside the two final tasks specified for this checkpoint.
- Independent user systemd asi-guest-memory-expire.timer installed/enabled/active, daily 03:17 UTC; user lingering enabled. Actual one-shot systemd timer on isolated network-none PostgreSQL 17.11 ran installed runner using service_role and existing retention migration. Exact counts: bindings=1, preferences=1, events=1, profiles=1, corporate=1, stays=1. Fresh active guest and other account retained, contacts retained, second run all zeros. Role lacking BYPASSRLS rejected. Fixture containers removed. Existing pg_cron scheduler is authoritative where installed; local timer rejects pg_cron to avoid duplicate cleanup.
- Production release gate: daily timer skips service until explicit approved local PostgreSQL container/database configured (target.env absent); no live DB migration/deletion or provider configuration performed. In managed PG use migration-owned pg_cron instead. No production cleanup claimed. No live messages, paid calls, Engine restarts, design or Next.js changes.
- COM-01 checked for the agreed technical VK/MAX + retention scheduler acceptance only, not full production communications readiness. External/live configuration and additional channel integrations must be verified before enabling those paths.


### CM-02 — завершающая техническая приёмка (06.12.2026)
- Owner-defined technical scope: all 8 sources implement the existing ChannelManagerLiveCoreAdapter through ASI normalized export v1. Objects, booking records, calendar/availability and explicit RUB minor-unit prices are validated before import; no fabricated availability, pricing, cancellation or vendor API fields.
- Avito and Sutochno native offline wire implementations retained with existing independent schema tests. Sutochno rates are available through normalized export only. Yandex Travel, Ostrovok, Ozon Travel, Bnovo, RealtyCalendar, TravelLine require reviewed actual vendor export/wire mapping when official specifications are available.
- Server-owned configuration validates source, account, connection, provider account reference, and external object-to-property mapping. Official-read-only mode accepts only an ASI vault reference format and refuses all API execution; real credentials never read. No claim that a reference proves valid partner credentials. Wrong account/source/property and malformed data fail closed, no raw error payload. No OTA writes or network.
- Existing runChannelManagerInitialSync internal providerImport branch checks persisted scope, dedicated cm02SourceId, provider_account_ref and one canonical property per connection, then uses existing imports/reconciliation/availability/booking path. Tested all eight sources with in-memory DB ports and rejection cases. No public UI/API route changed.
- Final targeted run: 131/131 PASS in 7 files, TCP blocked; TypeScript typecheck and diff check PASS.
- CM-02 accepted for the requested normalized import/typed contract scope, NOT real API certification. Legacy storage provider other remains shared by five OTA; current uniqueness property/provider prevents independent simultaneous OTA connections for one property. Explicit source-aware connection identity, concurrent multi-source sync, reconciliation and single-writer cutover remain CM-03. Do not retag an existing connection or combine distinct sources into it.
- Partner specification, approved raw-data mapping, actual keys and live read/write admission remain separate; no production migration, deployment, provider requests, real sends, payment, Engine restart or Next.js/design changes. See docs/channel-manager-cm02-provider-import.md.


### CM-03 — завершающая техническая приёмка (06.12.2026)
- Additive migration 20261206120000: independent source_id under legacy provider other, unique property_setup_id/provider/source_id, immutable source identity, preserves legacy connection IDs and child references. Explicitly tagged OTA backfilled, unknown legacy source not guessed. Three OTA on one property verified; duplicate/retag rejected, access statuses and prices isolated. Legacy unqualified IDs require reviewed mapping before normalized import; no silent identity merge.
- Live Core CM-02 import now checks persisted source identity, processes only booking IDs observed in supplied export, retains possible_duplicate as candidate on repeated reconciliation and still rejects foreign matched pointers. Existing connection-scoped persistence and canonical availability controls retained.
- Read-only multichannel comparator: explicit selected sources, property/account, horizon, availability and per-channel rates; missing data unknown, possible overlaps/duplicate bookings, inconsistent calendar and rate drift block acceptance. No automatic external writes. Old offline cutover requires successful current booking comparison.
- Technical handoff external_only -> frozen -> asi_only -> rollback_frozen -> external_only, explicit owner approval, simulated verified disable/drain evidence, unchanged clean comparison digest, separate live admission and stale revision rejection. Service-only PostgreSQL CAS on property setup + canonical account and revision persists transition, validates phase order and digest; no actual publisher permission is granted. Live evidence verifier, authoritative source-set/observation freshness, actual transport fence and admission must be verified before live use; comparator and state service are internal, not deployed polling/publisher.
- PostgreSQL 17.11, network-none disposable instance: original access/import migration plus new source and CAS migration PASS (CM03_SQL_PASS), existing data preserved, source/child isolation, foreign account, stale revision, skipped fence, changed digest and invalid rollback rejected, client roles denied. Fixture removed. This is a migration slice, not full production schema.
- Final targeted run: 170/170 PASS (8 files, Node TCP blocked); TypeScript and diff check PASS.
- CM-03 checked in agreed technical offline/contract scope, no claim of actual multi-OTA live sync or provider-side cutover. External API specifications, actual credentials and live writer admission remain separate. No production migration/deploy, Engine restart, design or Next.js changes. See docs/channel-manager-cm03-multichannel.md.


## LAUNCH-01 final technical offline acceptance (2026-12-06)

- Three-property registration/cabinet journey with independent slots, property identities, selections, drafts and reports. Preserves first-property identity and canonical account isolation. Existing operator-reviewed normalized imports use Live Core; no proprietary provider wire format or access is invented.
- Canonical pilot start checks operational readiness and reviewed external imports. Report is generated on demand after 14 days; continuation requires scoped paid entitlement. No real unattended 14-day execution or automatic report scheduler asserted.
- Unified subscription order preparation is owner-only and uses configured amount/period for an agreed property portfolio. Unbound pending orders do not activate access. Service-only payment binding and idempotent verified settlement preserve remaining paid time on renewal. Same active portfolio only; one pending order per account; pending-order changes, refunds and auto-charge remain release/business gates.
- Final targeted run: 189/189 PASS in 16 files with TCP blocked. Includes repeated linked synthetic four-product/three-property domain scenario plus separate registration, reviewed import, pilot action and subscription route tests. Mocked boundaries are not full browser or production E2E. TypeScript and diff check PASS.
- Four actual migration files applied to a minimal disposable PostgreSQL 17.11 fixture; LAUNCH_SQL_PASS, fixture removed. Order scope, missing reports, idempotency, exact binding, renewal and privilege boundaries verified. Full production-schema and role compatibility are not asserted.
- Technical offline checklist: 13/13. Production remains NO-GO pending approved tariff, secure live checkout integration, full-schema staging/browser verification, runtime/identity/retention gates and provider-specific contracts, keys, native mappings and actual live writer admission. No real charge, OTA request, deployment, production migration or Engine restart. See docs/ru-launch-technical-acceptance.md.
