# Global auth — локальная браузерная приёмка (synthetic / no-send)

Переменные перед preview:

- `SESSION_SECRET` — не короче 32 символов
- `ASI_SYNTHETIC_NO_SEND=YES`
- `EMAIL_AUTO_SEND` — не `YES`
- `ASI_AUTH_SKIP_EMAIL_VERIFICATION` — **не** задавать (в прод-поведении email обязателен)

## Сценарии

1. **Регистрация email** на `/ru/connect` → страница «Проверьте почту» → synthetic-ссылка (в debug-ответе или логе `[AuthEmail][synthetic]`) → `/ru/auth/verify` → редирект в кабинет.
2. **Неподтверждённый доступ** — до verify кабинет ограничен `/dashboard/pending-verification` и `/dashboard/settings`.
3. **Повторный вход** email/пароль, **выход** и снова вход.
4. **Забыли пароль** — `/ru/auth/forgot-password` → synthetic reset link → новый пароль → старая сессия недействительна (повторный запрос `/api/auth/session` без cookie).
5. **Google** (при env): новый аккаунт по `sub`; существующий email+пароль без привязки → ошибка `email_exists_need_login`, без слияния по email.
6. **Привязка Google** — вход по паролю → `/dashboard/settings` → «Привязать» (redirect flow `link=1`).
7. **Настройки** — смена пароля, статус email, заглушки Яндекс ID / VK ID.
8. **Tenant isolation (регрессия)** — после входа tenant A: dashboard API не принимает чужой `accountId` в body (см. `channel-manager-create-path-isolation`, `journey.test.ts`).

## Ожидаемые инварианты

- Ответ `forgot-password` одинаков для известного и неизвестного email.
- Токены verify/reset одноразовые.
- Rate limit 429 на серии быстрых запросов.
- Telegram/email — только synthetic при `ASI_SYNTHETIC_NO_SEND=YES`.