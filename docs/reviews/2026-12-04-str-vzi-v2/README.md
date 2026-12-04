# ВЗИ V2 — исследовательский пакет (теневой режим)

Дата: 2026-12-04
Расход: **0 ₽**
Статус: исследование и изолированный прототип. Не production, не Engine, не `main`, не публичный scoring.

## Что здесь

| Файл | Назначение |
| --- | --- |
| [../2026-12-04-str-vzi-v2-design.md](../2026-12-04-str-vzi-v2-design.md) | Проект методологии |
| [category-coefficients.json](./category-coefficients.json) | Настраиваемые веса и кривые затухания. Не эмпирически подтверждены |
| [independent-examples.json](./independent-examples.json) | Независимые численные примеры |
| [calibration-matrix-shadow.json](./calibration-matrix-shadow.json) | Каталог 50 канонических адресов + расширение, без подмены V1-коридоров |
| [questions-strigunov.md](./questions-strigunov.md) | Вопросы для корректировки методики |
| `scripts/research/vzi-v2/` | Изолированный расчёт V2 и сравнение с записанным V1 |

## Жёсткие границы

- Не импортировать и не вызывать `src/lib/location/**`.
- Не писать в `LocationDecision` / `LocationPublicSummary` / `finalScore`.
- Не считать коэффициенты «восстановленными числами Стригунова».
- Не покупать API и не гонять live Overpass.
