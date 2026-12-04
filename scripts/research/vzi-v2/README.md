# Isolated VZI V2 shadow prototype

Offline calculator for the VZI V2 design. It does not import `src/lib/location`, does not change public scoring, and does not call paid APIs.

Cost: **0 ₽**.

## Run

```bash
node scripts/research/vzi-v2/engine.test.mjs
node scripts/research/vzi-v2/compare.mjs
node scripts/research/vzi-v2/compare.mjs --coefficients docs/reviews/2026-12-04-str-vzi-v2/category-coefficients.json
```

## What it computes

- Per-object contribution with a full factor trace (`W`, `S`, `Sig`, `L`, `Y`, `R`, decay, access, confidence).
- Per-category diminishing returns.
- Geometric decay from haversine; walk/transit kept as a separate accessibility diagnostic.
- Completeness `C` as a publication gate, not as a hidden multiplier of VZI.
- Comparison against a recorded V1 snapshot on the same fixture objects.

Coefficients are starting engineering values. They are not empirically confirmed occupancy weights.
