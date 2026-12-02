# PR #693 — закрытие независимого аудита (Grok BLOCK)

HEAD фиксируется после push ветки `feat/global-auth-registration-v1`.

## E2E disposable БД

```powershell
# Локальный disposable Postgres (только loopback :5432/asi_recovery_test). Не production.
$env:ASI_DISPOSABLE_POSTGRES_URL='postgresql://postgres:postgres@127.0.0.1:5432/asi_recovery_test'
$env:ASI_SYNTHETIC_NO_SEND='YES'
$env:DRY_RUN_TELEGRAM_OUTBOUND='YES'
npx vitest run src/lib/auth/__tests__/global-auth-disposable.pg.integration.test.ts
```

E2E покрывает: migration+GRANT/RLS, shared `auth_reserve_rate_limit` между двумя подключениями, `auth_reset_password_atomic`, явную привязку legacy Google без auto-merge.

Cross-site POST на auth routes отклоняется `rejectCrossSiteAuthMutation` (Origin + `Sec-Fetch-Site`).

Обязательные флаги стенда: `ASI_SYNTHETIC_NO_SEND=YES`, `DRY_RUN_TELEGRAM_OUTBOUND=YES`, `ASI_AUTH_SKIP_EMAIL_VERIFICATION` не задавать, `ASI_AUTH_DEBUG_SYNTHETIC_PATHS` не задавать на приёмке.

Synthetic debug paths: только `NODE_ENV≠production` **и** `ASI_AUTH_DEBUG_SYNTHETIC_PATHS=YES`.