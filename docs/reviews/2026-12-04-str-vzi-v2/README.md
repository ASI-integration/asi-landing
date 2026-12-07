# ВЗИ V2 — исследовательский пакет (теневой режим)

Дата: 2026-12-04
Расход: **0 ₽**
Статус: исследование и изолированный прототип. Не production, не Engine, не `main`, не публичный scoring.

## Что здесь

| Файл | Назначение |
| --- | --- |
| [../2026-12-04-str-vzi-v2-design.md](../2026-12-04-str-vzi-v2-design.md) | Проект методологии |
| [../2026-12-04-str-business-model-channel-manager.md](../2026-12-04-str-business-model-channel-manager.md) | Бизнес-модель, OTA, менеджер каналов, четыре направления сайта |
| [category-coefficients.json](./category-coefficients.json) | Текущие стартовые веса (командированные / повтор). Не эмпирически подтверждены |
| [category-coefficients.pre-addendum.json](./category-coefficients.pre-addendum.json) | Черновик весов до аддендума |
| [independent-examples.json](./independent-examples.json) | Независимые численные примеры |
| [calibration-matrix-shadow.json](./calibration-matrix-shadow.json) | Каталог 50 канонических адресов + расширение, без подмены V1-коридоров |
| [questions-strigunov.md](./questions-strigunov.md) | Вопросы для корректировки методики |
| [public-site-four-directions.md](./public-site-four-directions.md) | Черновик четырёх направлений сайта, не публичный copy |
| `scripts/research/vzi-v2/` | Изолированный расчёт V2 и сравнение с записанным V1 |

## Жёсткие границы

- Не импортировать и не вызывать `src/lib/location/**`.
- Не писать в `LocationDecision` / `LocationPublicSummary` / `finalScore`.
- Не считать коэффициенты «восстановленными числами Стригунова».
- Не покупать API и не гонять live Overpass.
