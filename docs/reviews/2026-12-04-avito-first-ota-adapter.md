# Первый OTA-адаптер ASI — Авито (офлайн-контракт)

**CANON_READ:** `2026-12-04.5`

**База:** `9f99a65b66521c866ec7c2aab86f353d99707374`

**Статус:** офлайн-адаптер на существующем Live Core. Не live, не production, не замена Bnovo.

**Расход:** 0 ₽. Реальные вызовы `api.avito.ru`, сообщения, МВД, платежи и внешние записи **не** активированы.

Релизный контур `STRIGUNOV4-READY-FOR-DEMO` заморожен (`ACCEPTED_REQUIRES_INDEPENDENT_RUN_EVIDENCE`). Этот пакет **не** этап демо-релиза и не merge в `main`.

Независимый аудитор на HEAD `43eab2f53f8dd0ae14f4290518e21a43d64e2ff7` вынес **BLOCK**. Этот документ фиксирует исправление контракта.

---

## 1. Официальный контракт, который подтверждён

Закреплённое зеркало OpenAPI 3.0.0 `Краткосрочнаяаренда.json`, version `1`:

| Поле | Значение |
| --- | --- |
| Файл | `src/lib/booking-ops/avito-str-spec/avito-str-openapi.json` |
| SHA-256 | `7cc814fc70f513aad3ab90deb1bb6216b270c47a7914b80528a3a7cc26ae1bd6` |
| Получено | 2026-12-04 |
| Зеркало | `https://raw.githubusercontent.com/18studio/avito_python_api/main/docs/avito/api/Краткосрочнаяаренда.json` |
| Каталог | [developers.avito.ru/api-catalog/str/documentation](https://developers.avito.ru/api-catalog/str/documentation) |
| Официальный первоисточник | **недоступен** в этот день: `GET https://developers.avito.ru/web/1/openapi/list` → HTTP 404. К `api.avito.ru` обращений не было. |

**Ограничение достоверности:** контрактные тесты пинят SHA зеркала. Перед live-допуском нужно повторно сверить файл каталога Авито.

### Методы краткосрочной аренды

| HTTP | Путь | operationId | Тело |
| --- | --- | --- | --- |
| GET | `/realty/v1/accounts/{user_id}/items/{item_id}/bookings` | getRealtyBookings | Query: `date_start`, `date_end` (обязательны), `with_unpaid` |
| POST | `/core/v1/accounts/{user_id}/items/{item_id}/bookings` | putBookingsInfo | `bookings[{date_start,date_end,type,comment}]`, `source` |
| POST | `/realty/v1/accounts/{user_id}/items/{item_id}/prices` | postRealtyPrices | `prices[{date_from,date_to,night_price,extra_guest_fee,minimal_duration}]` |
| POST | `/realty/v1/items/intervals` | putIntervals | `item_id`, `intervals[{date_start,date_end,open}]`, `source` |
| POST | `/realty/v1/items/{item_id}/base` | postBaseParams | `minimal_duration`, `night_price`, `extra_guest_fee`, `instant`, `refund`, `discount` (и подтверждённые `extra_guest_threshold`, `fees`) |

### Семантика конечной даты

- Occupancy: открытый конец. Последний день брони доступен гостю. Одна занятая ночь = два календарных дня (`date_start` + `date_end`). Занятые ночи — `[date_start, date_end)`.
- Intervals: открытый конец. Последний день интервала недоступен как открытая ночь. Одна открытая ночь = два календарных дня. Ночи — `[date_start, date_end)`. Пересечения запрещены; смежные `date_end`/`date_start` допустимы. Даты на 365 ночей вперёд, которых нет в запросе, считаются закрытыми. Пустой список закрывает продажи на год. Отказ не меняет сохранённое состояние.
- Prices: `date_to` **включительно**. Суммы — целые рубли.

### Occupancy 409 и overbook

- Пересечение occupancy с оплаченной броней Авито (`status=active`) → **409**. Ни один интервал запроса не закрывается.
- Совпадение `date_end` одной брони и `date_start` другой допустимо.
- POST prices: неподтверждённые брони (`pending`) на занятых датах переводятся в документированный статус **overbook**. В enum GET bookings этого статуса нет.

### `safe_deposit.tax`

Официальное описание: «Комиссия Авито». Это комиссия с предоплаты (`safe_deposit` = внесённая предоплата), не налог и не полный split выплаты за проживание. `payout` по-прежнему отсутствует в контракте.

Официальный пример брони: `avito_booking_id`, `base_price`, `check_in`, `check_out`, `contact{name,email,phone}`, `guest_count`, `nights`, `safe_deposit{owner_amount,tax,total_amount}`, `status`.

Статусы GET: `active`, `canceled`, `pending`. `overbook` — только эффект POST prices. Неизвестный статус остаётся `unknown`.

### Смежные официальные методы

- `GET /core/v1/items` и `GET /core/v1/accounts/{user_id}/items/{item_id}` — импорт объявлений. **ID категории краткосрочной аренды в контракт не выдуман.**
- `GET /core/v1/accounts/self`, `GET /core/v1/accounts/{user_id}/balance` — кабинет Авито, не реестр выплат за брони.
- OAuth `POST /token/`, скоупы `short_term_rent:read/write`, `items:info`, `user:read`, `user_balance:read`, `user_operations:read`, `messenger:read/write`.

### Чего в официальном контракте нет

- webhook броней STR;
- GET prices / GET calendar / GET intervals;
- отдельный метод отмены брони;
- split комиссии и выплаты по проживанию сверх `safe_deposit.tax`;
- курсор инкрементальной синхронизации Авито;
- зафиксированный category id краткосрочной аренды.

---

## 2. Устранение замечаний независимого аудитора (BLOCK)

| Замечание Grok | Исправление |
| --- | --- |
| Occupancy `{ date }` | `bookings[{date_start,date_end,type,comment}]` + `source`; конец исключён |
| Prices `periods` / `price` | `prices[{date_from,date_to,night_price,extra_guest_fee,minimal_duration}]`; `date_to` включительно |
| Intervals `date_from`/`date_to` | `date_start`,`date_end`,`open`; год вперёд закрыт без переданных интервалов |
| Base `min_stay_days` | `BaseParams`: `minimal_duration`,`night_price`,`extra_guest_fee`,`instant`,`refund`,`discount` |
| `safe_deposit.tax` как налог | Комиссия Авито с предоплаты; `commissionSource=safe_deposit.tax`; payout не выдуман |
| Адаптер и симулятор взаимно подтверждают ошибку | AJV по пину OpenAPI; fixtures — примеры спецификации; симулятор не oracle |
| Нет SHA/происхождения спецификации | `provenance.json`: version 1, зеркало, 2026-12-04, SHA-256, 404 первоисточника |
| Нет отрицательных тестов старых payload | `AVITO_REJECTED_LEGACY_PAYLOADS` + `inventedAvitoWriteFields` |
| Нет 409 overlap | Симулятор/адаптер: 409, occupancy не применяется |
| Нет перехода pending → overbook | POST prices переводит pending на занятых датах в `overbook` |
| Опасная массовая доступность | Пустой `intervals` валиден по схеме, но ASI требует runtime-`confirmYearAheadClose`; отказ не пишет состояние |
| Пересечение intervals | Запрещено; смежные интервалы из официального примера допустимы; при отказе состояние не меняется |
| Горизонт года вперёд | Календарь проверяет все 365 ночей, не только окно GET bookings |
| Нет общего стандарта OTA | `channel-manager-ota-contract.ts` в существующем Live Core, без второй подсистемы |

---

## 3. Что реализовано в Live Core

Файлы:

- `src/lib/booking-ops/channel-manager-avito-contract.ts`
- `src/lib/booking-ops/channel-manager-avito-schema-validator.ts`
- `src/lib/booking-ops/channel-manager-avito-simulated-transport.ts`
- `src/lib/booking-ops/channel-manager-avito-adapter.ts`
- `src/lib/booking-ops/channel-manager-avito-ingest.ts`
- `src/lib/booking-ops/channel-manager-ota-contract.ts`
- `src/lib/booking-ops/avito-str-spec/`

Поведение:

- импорт объявлений и сопоставление `item_id → propertyId`;
- чтение новых броней, изменений и отмен через повторный GET;
- синхронизация занятости и тарифов только через имитируемый транспорт официальных POST;
- финансовые факты из `base_price` и `safe_deposit`; комиссия = `safe_deposit.tax` (предоплата); payout = `null`;
- контакт гостя — кандидат идентичности, без автосклейки;
- ingest вызывает существующий lifecycle (уборка, черновики коммуникаций, dry-run);
- 409 overlap, 429/500/разрыв связи — retryable кроме 409; повтор GET идемпотентен;
- изоляция `asiAccountId` + `avitoUserId`; красный режим владельца требует подтверждения;
- `connected=false`, `supportsRealApi=false`, `writePrices=false`, `writeAvailability=false`.

Остальные кандидаты квоты 4–6 остаются `UnavailableLiveCoreAdapter`. Второй менеджер каналов не создан. `dist_*` не используется.

Общий стандарт: `ASI_OTA_CONTRACT_VALIDATION_RULES` — пинить спецификацию, валидировать сериализованные запросы независимой схемой, брать fixtures из официального примера, иметь отрицательные тесты и отдельную проверку массовой доступности. Симулятор не является источником схемы.

---

## 4. Требования официального партнёрского доступа ASI Global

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
