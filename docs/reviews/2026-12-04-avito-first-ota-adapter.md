# Первый OTA-адаптер ASI — Авито (офлайн-контракт)

**CANON_READ:** `2026-12-04.4`

**База:** `9f99a65b66521c866ec7c2aab86f353d99707374`

**Статус:** офлайн-адаптер на существующем Live Core. Не live, не production, не замена Bnovo.

**Расход:** 0 ₽. Реальные вызовы `api.avito.ru`, сообщения, МВД, платежи и внешние записи **не** активированы.

Релизный контур `STRIGUNOV4-READY-FOR-DEMO` заморожен (`ACCEPTED_REQUIRES_INDEPENDENT_RUN_EVIDENCE`). Этот пакет **не** этап демо-релиза и не merge в `main`.

---

## 1. Официальный контракт, который подтверждён

Источник: каталог [developers.avito.ru/api-catalog](https://developers.avito.ru/api-catalog), спецификация `Краткосрочнаяаренда.json`, страница [str/documentation](https://developers.avito.ru/api-catalog/str/documentation).

### Методы краткосрочной аренды

| HTTP | Путь | Назначение |
| --- | --- | --- |
| GET | `/realty/v1/accounts/{user_id}/items/{item_id}/bookings` | Список броней. Query: `date_start`, `date_end`, `with_unpaid` |
| POST | `/core/v1/accounts/{user_id}/items/{item_id}/bookings` | Календарь занятости. Body `bookings: [{ date }]` |
| POST | `/realty/v1/accounts/{user_id}/items/{item_id}/prices` | Тарифы периода: цена ночи, доплата за гостя, мин. срок |
| POST | `/realty/v1/items/intervals` | Интервалы доступности |
| POST | `/realty/v1/items/{item_id}/base` | Базовые параметры, поле `min_stay_days` |

Официальный пример брони: `avito_booking_id`, `base_price`, `check_in`, `check_out`, `contact{name,email,phone}`, `guest_count`, `nights`, `safe_deposit{owner_amount,tax,total_amount}`, `status`.

Статусы STR из OpenAPI-перечисления: `active`, `canceled`, `pending`. Неизвестный статус остаётся `unknown`.

### Смежные официальные методы, которые адаптер использует честно

- `GET /core/v1/items` и `GET /core/v1/accounts/{user_id}/items/{item_id}` — импорт объявлений. **ID категории краткосрочной аренды в контракт не выдуман.**
- `GET /core/v1/accounts/self`, `GET /core/v1/accounts/{user_id}/balance` — кабинет Авито, не реестр выплат за брони.
- OAuth `POST /token/`, скоупы `short_term_rent:read/write`, `items:info`, `user:read`, `user_balance:read`, `user_operations:read`, `messenger:read/write`.

### Чего в официальном контракте нет — и поэтому нет в адаптере

- webhook броней STR;
- GET prices / GET calendar / GET intervals;
- отдельный метод отмены брони;
- split комиссии и выплаты по брони;
- курсор инкрементальной синхронизации Авито;
- зафиксированный category id краткосрочной аренды.

`POST /core/v1/accounts/operations_history` и Messenger API подтверждены как методы каталога, но полный payload здесь не захвачен. Адаптер их **не имитирует выдуманной схемой**. Исходящие сообщения Авито не отправляются.

---

## 2. Что реализовано в Live Core

Файлы:

- `src/lib/booking-ops/channel-manager-avito-contract.ts`
- `src/lib/booking-ops/channel-manager-avito-simulated-transport.ts`
- `src/lib/booking-ops/channel-manager-avito-adapter.ts`
- `src/lib/booking-ops/channel-manager-avito-ingest.ts`

Поведение:

- импорт объявлений и сопоставление `item_id → propertyId`;
- чтение новых броней, изменений и отмен через повторный GET;
- синхронизация занятости и тарифов только через имитируемый транспорт официальных POST;
- финансовые факты только из `base_price` и `safe_deposit`; комиссия = `null`;
- контакт гостя — кандидат идентичности, без автосклейки;
- ingest вызывает существующий lifecycle (уборка, черновики коммуникаций, dry-run);
- 429/500/разрыв связи — retryable; повтор GET идемпотентен; конфликт дат эскалируется контуром;
- изоляция `asiAccountId` + `avitoUserId`; красный режим владельца требует подтверждения;
- `connected=false`, `supportsRealApi=false`, `writePrices=false`, `writeAvailability=false`.

Остальные кандидаты квоты 4–6 остаются `UnavailableLiveCoreAdapter`. Второй менеджер каналов не создан. `dist_*` не используется.

---

## 3. Требования официального партнёрского доступа ASI Global

Чтобы Авито работал как менеджер каналов **для многих владельцев**, недостаточно ключей одной личной учётки.

1. Юрлицо / ИП и профиль недвижимости на Авито.
2. Платный профессиональный тариф API.
3. Заявка приложения на [developers.avito.ru/applications](https://developers.avito.ru/applications). По документации Авито сейчас регистрируют только доверенные приложения партнёров.
4. OAuth `authorization_code` от лица каждого владельца, Redirect URI только https. `client_credentials` покрывает один свой аккаунт, не CM.
5. Минимальные скоупы: `short_term_rent:read`, затем `short_term_rent:write` только после live-допуска; `items:info`; `user:read`; баланс/операции — если нужна сверка кабинета, не путать с выплатой брони; `messenger:read` отдельно, `messenger:write` — отдельный допуск на реальные сообщения.
6. Явное согласие каждого владельца ASI; ключи и токены не пересекают аккаунты.
7. Dual-run со сторонним МК без конкурирующих live-записей, пока нет `live_write_admission`.
8. Секреты — отдельный owner gate. В этом контуре секреты не создаются и не читаются.

Машинная копия списка: `ASI_AVITO_PARTNER_ACCESS_REQUIREMENTS`.

Оставшиеся гейты live: `credentials_owner_gate`, `read_only_pilot_admission`, `live_write_admission`.
