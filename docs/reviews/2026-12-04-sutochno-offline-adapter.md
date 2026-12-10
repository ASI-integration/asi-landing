# Второй OTA-адаптер ASI — Суточно.ру (офлайн-контракт)

**CANON_READ:** `2026-12-04.5`

**База:** `f06becfa0789c229541ba64aec9a87f2f855a247` (принятый пакет Авито, `APPROVE_OFFLINE`, 51/51)

**Статус:** офлайн-адаптер на существующем Live Core. Не live, не production, не второй менеджер каналов, не почасовая аренда.

**Расход:** 0 ₽. Реальные вызовы Суточно.ру, сообщения, МВД, платежи и внешние записи **не** активированы.

Релизный контур `STRIGUNOV4-READY-FOR-DEMO` заморожен. Этот пакет **не** этап демо-релиза и не merge в `main`. `RELEASE-EXCEPTION` не запрашивается.

---

## 1. Официальный контракт, который подтверждён

Закреплённое ASI-кодирование публичных справочных страниц Суточно.ру, OpenAPI 3.0.3, version `2026-12-04.1`:

| Поле | Значение |
| --- | --- |
| Файл | `src/lib/booking-ops/sutochno-cm-spec/official-public-contract.json` |
| SHA-256 | `1f4645edb122d0e8594bccd2166fa475cc5f5bcf5b9960641f6a9c4a8f5790eb` |
| Получено | 2026-12-04 |
| Страницы | [Channel Manager](https://sutochno.ru/help/arendodateli/bronirovanie/channel-manager), [iCal](https://sutochno.ru/help/arendodateli/bronirovanie/synchro), [календарь](https://sutochno.ru/help/arendodateli/bronirovanie/calendar) |
| SHA страниц | `channel-manager.md` `3063bf0a…e93d8`; `synchro.md` `2ee9b54a…c1f7`; `calendar.md` `aa1bac0c…d16f` |

**Ограничение достоверности:** это кодирование публичной справки и RFC 5545 DATE, не vendor OpenAPI Channel Manager. Перед live-допуском нужен официальный партнёрский контракт Суточно.ру.

### Подтверждённые методы

| Метод | Источник | Тело |
| --- | --- | --- |
| GET `/ical/export` | справка iCal | `text/calendar`, занятые даты, `DTEND` исключён |
| PUT `/ical/import-feed` | справка iCal | ASI размещает ICS; хост вставляет URL импорта в Суточно.ру. Это не REST-запись в `api.sutochno.ru` |
| OWNER_BINDING `/owner/sync-key` | справка CM | ключ из ЛК после публикации объекта |

### Семантика дат

- Occupancy iCal: открытый конец. Ночи — `[DTSTART, DTEND)`. Смежные `DTEND`/`DTSTART` допустимы.
- Почасовые `DTSTART`/`DTEND` с временем отклоняются. В этом пакете почасовая аренда выключена.
- Повтор UID в одном календаре отклоняется. Исчезновение VEVENT на следующем опросе = отмена занятости.

### Чего в публичном контракте нет — реализация остановлена

| Метод | Блокер |
| --- | --- |
| REST-каталог объектов | `SUTOCHNO_CM_API_CONTRACT_UNAVAILABLE` |
| REST броней, изменений, гостя, телефона | тот же |
| REST тарифов, min stay, числа номеров | справка называет их возможностями CM, **проводной формат не опубликован** |
| Финансы / выплаты / комиссия | не описаны |
| Host-cabinet scraping / Travelpayouts affiliate search | чужой контур, не CM |
| Почасовая занятость | запрет пакета |

Симулятор не является источником схемы. Неподтверждённые методы отвечают `method_not_in_official_contract`.

---

## 2. Что реализовано в Live Core

Файлы:

- `src/lib/booking-ops/channel-manager-sutochno-contract.ts`
- `src/lib/booking-ops/channel-manager-sutochno-schema-validator.ts`
- `src/lib/booking-ops/channel-manager-sutochno-simulated-transport.ts`
- `src/lib/booking-ops/channel-manager-sutochno-adapter.ts`
- `src/lib/booking-ops/channel-manager-sutochno-ingest.ts`
- `src/lib/booking-ops/sutochno-cm-spec/`

Поведение:

- импорт объектов = сопоставление опубликованного объявления и ключа синхронизации, без выдуманного каталога;
- чтение занятости, изменений и отмен через повторный GET iCal;
- публикация занятости только через имитируемый iCal import feed;
- тарифы и финансы не выдуманы: `readRates()=[]`, `collectFinanceFacts()=[]`;
- контакт гостя из iCal отсутствует, `autoMerge=false`;
- ingest вызывает существующий lifecycle (уборка, черновики, dry-run);
- 409 overlap для квартиры, 429/500/разрыв — retryable; повтор идемпотентен;
- изоляция `asiAccountId` + `sutochnoOwnerId`; отель — один ключ на категории; квартира — ключ на объявление;
- пустой iCal требует `confirmMassOpen`; закрытие ≥60 ночей — `confirmMassClose`; отказ не пишет состояние;
- `connected=false`, `supportsRealApi=false`, `writePrices=false`, `writeAvailability=false`.

Пакет Авито не переписывался. В каталоге квоты Суточно.ру получил тот же статус `offline_contract_ready`. `dist_*` не используется. Второй менеджер каналов не создан.

---

## 3. Требования официального партнёрского подключения ASI Global

1. Юрлицо / ИП и договоры с владельцами.
2. Объекты сначала публикуются в экстранете Суточно.ру.
3. **ASI нет в официальном списке Channel Manager.** Нужно письмо в отдел партнёров: `info@sutochno.ru`, 8 (800) 555 26 08, +7 (499) 653 99 26.
4. После whitelist: ключ из «Синхронизация календаря». Квартира — ключ на объявление; отель — один ключ на все категории.
5. К одному объекту — только один Channel Manager. Только один тариф.
6. Пока CM-API не выдан, легальный офлайн-контур — iCal занятости с задержкой до 2 часов, без цен и гостя.
7. Явное согласие каждого владельца; ключи не пересекают аккаунты.
8. Dual-run со сторонним МК без конкурирующих live-записей.
9. Секреты — отдельный owner gate. В этом контуре секреты не создаются и не читаются.

Машинная копия: `ASI_SUTOCHNO_PARTNER_ACCESS_REQUIREMENTS`.

Оставшиеся гейты live: `partner_whitelist`, `credentials_owner_gate`, `read_only_pilot_admission`, `live_write_admission`.

**Блокер реализации неподтверждённых методов:** `SUTOCHNO_CM_API_CONTRACT_UNAVAILABLE` — нет публичного HTTP/XML контракта собственного менеджера каналов; ASI не в whitelist.


## 2026-12-05 baseline verification
Canonical LF SHA-256 1f4645edb122d0e8594bccd2166fa475cc5f5bcf5b9960641f6a9c4a8f5790eb; Windows CRLF raw SHA-256 d0925438cea0e53beb6f670d399cc6f4c09ace94c09a22e05f7089803bc8a22e. Normalization matches the pinned contract and all three public help-page hashes. No vendor API contract is asserted.
