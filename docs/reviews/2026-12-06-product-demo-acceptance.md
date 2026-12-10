# Предметная приёмка четырёх продуктов ASI
Дата: 06.12.2026. Канон 2026-12-06.1.

Предлагаемый порядок: коммуникации, бронирования, локация, менеджер каналов;
затем российская витрина и согласованная выкладка. Не пересчитывать
исторический офлайн-чеклист. Четыре публичных продукта, двенадцать
функциональных пунктов прежнего чеклиста и отдельный этап LAUNCH.
Готовность демо не равна production-допуску.

Голос: минимум девять из двенадцати требований канона должны пройти
практическую приёмку на реальном звуке. Не считать тесты абстрактного
контроллера доказательством работы микрофона, разделения говорящих или
автоматического определения языка. Не перебивать, учитывать паузы,
различать участников и фоновую речь, отвечать голосом — приоритеты.
Конфиденциальность, права доступа и выключение микрофона не являются
опциональными 25 процентами. Никаких точных расстояний по одному микрофону.

Первый аудит рабочей ветки bcae146: 66/73 PASS. Существующий голосовой
слой принимает готовые транскрипты; исходники непрерывного браузерного
разговора в проверенной ветке не обнаружены. Не утверждать, что внешний
preview синхронизирован с этой веткой.

Первый узкий исправленный срез: политика TTS сохраняет явное предпочтение
пользователя и зеркалирование формата; пароли и коды остаются текстом,
финансовые ответы только с безопасной нейтральной фразой, неполное
выделение копируемых данных не допускает их озвучивания. Три устаревшие
проверки принудительной озвучки текста приведены к действующей политике
с сохранением проверки голосовой ветки и новым отрицательным тестом.
Четыре дополнительных проверки. Расширенный набор 87/89, политика
ответов 39/39; TypeScript PASS. Остались два прежних падения voice-layer:
маршрутизация приветствия и срочная эскалация. Не объявлять голосовую
приёмку завершённой. Нет реального аудиотеста, новых провайдеров или
подтверждения 9/12. Engine и production не изменялись.

## Срез одного собеседника и 12 языков (канон .2)
Контроллер single-speaker-dialogue.ts и dialogue-languages.ts: начало сессии
только явно, события начала/конца речи, объединение финальных фрагментов,
паузы 1800/3500 мс (предварительная настройка), явная незавершенность не
отправляется автоматически, отмена ответа при продолжении речи, подавление
устаревших результатов, команда остановки воспроизведения, контекст 12
доставленных реплик, очистка при завершении. Контроллер не исполняет эффекты:
его должен подключить транспорт с настоящими VAD/STT/TTS. Язык берется из
данных распознавания или явного выбора; не угадывается по алфавиту.
STT-адаптер сохраняет необязательное поле языка от провайдера и не требует
неподдерживаемого формата ответа. OpenRouter prompt сохраняет исходную речь.
При отсутствии сведений язык не выдумывается.

Проверено: 80/80 целевых тестов (7 файлов), TypeScript PASS, diff check PASS.
Два старых падения voice-layer из прошлого среза здесь не исправлялись
и не входят в эти 80. Браузерный микрофон, аудиопоток, акустическое
определение языка, смысловое завершение реплики и синтез речи на всех
языках не проверены. Нет нового публичного демо, платных вызовов,
отправок, запуска Engine или изменения production.

## Adaptive Voice Onboarding — 2026-12-06.3
Owner accepted sample quality of Eleven v4 Turbo Jade/Talia in Russian
and English. No live dialogue acceptance. Public onboarding is accessible
regardless of property ownership. Policy module adaptive-onboarding-policy.ts
allows extensions for server-validated profile progress or relevant new
product/trust questions. Initial 60-second allowance and 900-second
anonymous ceiling are configurable design targets, not production limits.
The pure evaluator checks an independent spend snapshot and permits only
a reservation request, never a provider call. Atomic durable reservation,
trusted assessment, session binding, profile persistence/transfer, UI and
end-to-end transport are not wired. Existing voice-budget-store remains
best-effort and must not serve as the public financial gate.
Verification: 79/79 targeted tests (5 files), including 12 new policy tests;
TypeScript and diff check PASS. No new paid API calls, deployments or
changes to production.

## Emergency engagement policy — canon 2026-12-06.4
Guest dialogue policy: 300s regular + 300s unresolved service reserve +
separate 300s emergency reserve (pilot ceiling, not runtime activation).
Urgent issues can request immediate escalation without first exhausting
regular minutes. Safety guidance remains free and deterministic even if
identity or budget is unavailable. Paid continuation requires useful
progress or a necessary clarification, verified guest/reservation scope,
valid cumulative counters and independent financial snapshot. Global HOLD
and all session/booking/property/account/day/global/emergency ceilings
fail closed. The pure decision permits a reservation request, never a
provider call. Atomic ledger, trusted sticky incident severity/closure,
free safety copy, deduplicated authorized handoff, counters, transport and
live semantic assessment still need integration. Handoff acceptance is not
incident resolution. No external sends or paid calls, no deployment.

Final targeted test evidence:
 Test Files  6 passed (6)
      Tests  99 passed (99)
TypeScript PASS; legacy voice-layer separate exit=1 (not fixed by this policy).

## Transcript emergency routing integration
Standalone telegram_voice/whatsapp_voice processMessage path recognizes narrow
direct RU/EN danger and access reports before ordinary role clarification.
Returns deterministic safety text, urgent escalation event and text-only flag.
No actual dispatch, paid reservation, or tenant review is created: legacy
voice aliases cannot prove guest/reservation/account binding. Verified
canonical webhook transport integration and authorized incident queue remain
open; do not describe the flag as enforcement at a real TTS caller.
The former /start assertion expected speak although the greeting asks for
role clarification; corrected to clarify, without altering greeting behavior.
The former urgent test expected an unscoped review; replaced by explicit
negative authorization and positive urgency/text-only checks. Added direct
Russian safety, RU/EN detection and hypothetical-question checks.
 Test Files  7 passed (7)
      Tests  108 passed (108)
TypeScript and diff check PASS. No real sends or paid calls.

## Independent communication finance gate — canon 2026-12-06.5
Private schema asi_comm_finance; default disabled and held, RUB micros,
no live bindings/rates/caps. DB owner provisions policy; service_role may
execute authorize_once only, no direct ledger write or reconciliation.
One transaction reserves the maximum and marks a unique attempt consumed;
lost response, uncertain provider outcome, retries and fallbacks are never
automatically refunded or replayed. Administrator reconciliation requires
external receipt verification; unexpected overrun closes the local gate.
Gate-row version serialization protects stale MVCC snapshots.
Disposable PostgreSQL 17.11, --network none, no real data:
FINANCE_BASE_FIXTURE_PASS; CONCURRENT_BOOKING_CAP_PASS;
REPEATABLE_READ_CAP_PASS; OVERRUN_AND_HOLD_PASS.
Evidence: /tmp/asi-comm-finance.Nm2CFK.
Server interface paid-provider-admission binds exact immutable prepared
payload hash to grant; rejects unavailable or held Engine observation,
invalid/mismatched grants, and ambiguous results; no auto retry.
117/117 targeted application tests (8 files), TypeScript PASS,
git diff check PASS. Evidence: /tmp/asi-comm-finance-app.nFnJn1.
No provider call, live migration, deployment or Engine change.
Not a live financial perimeter: private DB connector, trusted pricing,
provider-specific enforced unit limits, canonical bindings and real
atomic global Engine dispatch fence remain prerequisites. Two HOLD
observations alone cannot guarantee an atomic cross-database fence.
Existing legacy voice/provider call sites remain unchanged; do not activate
paid voice until all relevant calls are routed through the real gate.
Supabase CLI not present on host; migration filename follows repository
convention, checked by disposable PostgreSQL only. No live Supabase advisor run.

## Admitted voice dialogue integration — canon 2026-12-06.6
New server-only guest pilot seam in admitted-voice-dialogue.ts.
Integration fixture connects admitted PCM STT to actual SingleSpeakerDialogue,
existing guest brain / injected safe-domain LLM, admitted pinned Turbo.
Each stage uses paid-provider-admission, exact payload hash and stable
session/key/stage attempt identifier; no implicit provider selection,
auto retries or alternative TTS. RU/EN fixture and Jade/Talia selection,
invalid/denied/ambiguous results, emergency text, copied data, model review
requests, rejected semantic output tested. 130/130 targeted tests (9 files),
TypeScript PASS, diff check PASS.
Evidence: /tmp/asi-admitted-dialogue-final.B1uCV0.
No actual provider call, public route, production migration or deployment.
The dispatch and engagement dependencies are mocked, not authoritative live
fences. Provider billing-unit upper bounds, cumulative trusted scope/time,
private finance connector, actual atomic global HOLD fence, browser audio
transport and legacy call site conversion remain open. No live acoustic or
English model quality acceptance. Public adaptive onboarding not connected.

## First-class text and mixed modality — canon 2026-12-06.7
Existing admitted-voice-dialogue shared brain now has an explicit text entry
and text success response, independent of STT/TTS configuration and microphone
consent. Voice reply to a typed message is an explicit choice. Speech to text
response skips TTS. Full accepted text is not clipped by the voice formatter.
The same session/turn/stage identifiers preserve one-shot LLM accounting;
a replay cannot spend twice. Modality is passed to the trusted stage policy;
actual durable time accounting, unified history, mid-turn cancellation and
browser preference persistence remain to integrate. Guest RU/EN seam only.
No new provider call, public route, production migration or deployment.
 Test Files  9 passed (9)
      Tests  138 passed (138)
TypeScript PASS; offline evidence: /tmp/asi-multimodal-dialogue.FteiPu

## Provider wire contract — offline only

New pure protocol codec provider-wire-contract.ts for the admitted guest
dialogue. Candidate OpenAI whisper-1: canonical PCM16/16kHz mono WAV,
multipart transcription with verbose_json and duration bound. Candidate
DeepSeek deepseek-flash: bounded JSON chat completion, explicit non-thinking,
no tools, one complete reply and bounded usage. These STT/LLM selections
are candidates, not an owner-approved production configuration.
Pinned ElevenLabs eleven_v4_turbo with Jade/Talia and RU/EN language:
stream endpoint, MP3 content type and bounded response. Header recognition
is not full MP3 decoding or proof of successful playback.
Unknown provider, extra request fields, understated units, malformed output,
non-200 status and oversized response rejected. No credential lookup,
fetch, external dispatch, auto-retry or fallback in the codec.
150/150 targeted tests in 10 files, TypeScript PASS.
Evidence: /tmp/asi-provider-wire.G8cGtD.
The real global Engine policy was read as cap=0, paused=0,
reason=OWNER_STAGE2_CONTINUOUS, which denies paid admission.
No change to the Engine, policy, live DB, credentials or provider account.
Next: authoritative provider transport, dual-ledger dispatch fence,
approved tariffs/units and billing reconciliation; bounded response reader
and real playback. The wire mapping and actual serialized request must be
bound to the admitted attempt; this codec alone cannot authorize a call.
No production readiness claim or live provider test.
