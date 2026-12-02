# PR #693 — закрытие независимого аудита (Grok BLOCK)

HEAD фиксируется после push ветки `feat/global-auth-registration-v1`.

## E2E disposable БД

```powershell
$env:ASI_DISPOSABLE_POSTGRES_URL='postgresql://...@127.0.0.1:5432/asi_recovery_test'
npx vitest run src/lib/auth/__tests__/global-auth-disposable.pg.integration.test.ts
```

Обязательные флаги стенда: `ASI_SYNTHETIC_NO_SEND=YES`, `DRY_RUN_TELEGRAM_OUTBOUND=YES`, `ASI_AUTH_SKIP_EMAIL_VERIFICATION` не задавать, `ASI_AUTH_DEBUG_SYNTHETIC_PATHS` не задавать на приёмке.

Synthetic debug paths: только `NODE_ENV≠production` **и** `ASI_AUTH_DEBUG_SYNTHETIC_PATHS=YES`.