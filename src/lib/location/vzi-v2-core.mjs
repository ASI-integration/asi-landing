#!/usr/bin/env node
/**
 * VZI V2 shadow calculator, ported from ASI-integration/asi-landing PR #696.
 * Original blob 52b79a631f4adce82838a444e0f63df1c7f7aafa; file I/O helpers removed, numerical formulas unchanged.
 * Stays outside the public location scoring module. Does not write public scores.
 * Coefficients are starting values, not empirically confirmed.
 */

export const SHADOW_CONTRACT = Object.freeze({
  mode: 'shadow',
  publicScoring: false,
  locationModuleImportForbidden: true,
  coefficientsStatus: 'DESIGN_ONLY_NOT_EMPIRICALLY_CONFIRMED',
  costRub: 0,
});

const DEFAULT_DIMINISHING = [1, 0.45, 0.2, 0.08];
const CORPORATE_CLASSES = new Set(['corporate_repeat', 'necessity_repeat']);
const TOURISM_CLASSES = new Set(['tourism']);

export function getCategory(coefficients, id) {
  const category = coefficients.byId.get(id);
  if (!category) throw new Error(`unknown VZI V2 category: ${id}`);
  return category;
}

export function clip(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function decayGeo(distanceM, category) {
  const distance = Number(distanceM);
  if (!Number.isFinite(distance) || distance < 0) throw new Error('d_geo must be a finite non-negative number');
  if (distance > category.Rmax_m) return 0;
  const ratio = distance / category.D0_m;
  return 1 / (1 + ratio ** category.p);
}

export function accessFactor({ d_geo: distanceGeo, d_walk: distanceWalk } = {}) {
  if (distanceWalk == null || !Number.isFinite(Number(distanceWalk)) || Number(distanceWalk) <= 0) {
    return { access: 1, walkUnknown: true };
  }
  if (!Number.isFinite(Number(distanceGeo)) || Number(distanceGeo) <= 0) {
    return { access: 1, walkUnknown: false };
  }
  return {
    access: clip(Number(distanceGeo) / Number(distanceWalk), 0.35, 1),
    walkUnknown: false,
  };
}

export function ringOf(distanceM) {
  if (distanceM <= 1000) return 1;
  if (distanceM <= 3000) return 3;
  if (distanceM <= 5000) return 5;
  if (distanceM <= 10000) return 10;
  return 'beyond';
}

export function v1Decay(distanceM) {
  return 1 / (1 + (distanceM / 520) ** 1.55);
}

function numberOr(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

export function objectContribution(object, coefficients) {
  const category = getCategory(coefficients, object.category);
  const scale = numberOr(object.S, 1);
  const significance = numberOr(object.Sig, 1);
  const lodging = numberOr(object.L, category.L);
  const yearRound = numberOr(object.Y, category.Y);
  const repeat = numberOr(object.R ?? category.R, 1);
  const overlap = numberOr(object.overlapFactor, 1);
  const confidence = clip(numberOr(object.confidence, 1), 0, 1);
  const distanceGeo = numberOr(object.d_geo ?? object.d_m, NaN);
  const decay = decayGeo(distanceGeo, category);
  const { access, walkUnknown } = accessFactor({
    d_geo: distanceGeo,
    d_walk: object.d_walk,
  });
  const base = category.W * scale * significance * lodging * yearRound * repeat;
  const contribution = base * decay * access * confidence * overlap;
  const seasonalResidual = category.W * scale * significance * lodging * (1 - yearRound) * decay * access * confidence * overlap;
  return {
    id: object.id ?? object.name,
    name: object.name,
    category: category.id,
    demandClass: category.demandClass ?? 'unspecified',
    labelRu: category.labelRu,
    d_geo: distanceGeo,
    d_walk: object.d_walk ?? null,
    d_transit_s: object.d_transit_s ?? null,
    ring: ringOf(distanceGeo),
    walkUnknown,
    transitUnknown: object.d_transit_s == null,
    contribution,
    seasonalResidual,
    v1DecaySameDistance: v1Decay(distanceGeo),
    trace: {
      W: category.W,
      S: scale,
      Sig: significance,
      L: lodging,
      Y: yearRound,
      R: repeat,
      base,
      D0_m: category.D0_m,
      p: category.p,
      Rmax_m: category.Rmax_m,
      decay,
      access,
      confidence,
      overlap,
      formula: 'W * S * Sig * L * Y * R * decay(d_geo) * access(d_geo,d_walk) * confidence * overlap',
    },
  };
}

export function diminishingTotal(contributions, schedule = DEFAULT_DIMINISHING) {
  const ranked = [...contributions].sort((left, right) => right.contribution - left.contribution);
  let total = 0;
  ranked.forEach((row, index) => {
    // LOC-02: preserve the first four original weights. A constant tail lets
    // dense OSM categories grow without bound. Continue the last observed
    // ratio geometrically, so extra same-category POIs have bounded influence.
    const last = schedule.length - 1;
    const tailRatio = last > 0 && schedule[last - 1] > 0
      ? Math.max(0, Math.min(0.99, schedule[last] / schedule[last - 1])) : 0;
    const weight = index <= last ? schedule[index] : schedule[last] * tailRatio ** (index - last);
    total += weight * row.contribution;
  });
  return { ranked, total };
}

export function completenessScore(input = {}, publication = {}) {
  const sources = clip(numberOr(input.sources, 1), 0, 1);
  const allowlist = clip(numberOr(input.allowlist, 1), 0, 1);
  const geocode = clip(numberOr(input.geocode, 1), 0, 1);
  const value = 0.4 * sources + 0.3 * allowlist + 0.3 * geocode;
  const unpublishBelow = numberOr(publication.completenessUnpublishBelow, 0.35);
  const wideIntervalBelow = numberOr(publication.completenessWideIntervalBelow, 0.6);
  let status = 'published';
  if (value < unpublishBelow) status = 'unpublished';
  else if (value < wideIntervalBelow) status = 'interval';
  return { C: round4(value), sources, allowlist, geocode, status, unpublishBelow, wideIntervalBelow };
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function publishVzi(raw, completeness, publication = {}) {
  const kMap = numberOr(publication.K_map, 8.5);
  const mapped = Math.round(100 * (1 - Math.exp(-raw / kMap)));
  if (completeness.status === 'unpublished') {
    return { vzi: null, vziInterval: null, status: 'insufficient_data', mapped };
  }
  if (completeness.status === 'interval') {
    return {
      vzi: mapped,
      vziInterval: { low: Math.max(0, mapped - 15), high: Math.min(100, mapped + 15) },
      status: 'interval',
      mapped,
    };
  }
  return { vzi: mapped, vziInterval: null, status: 'published', mapped };
}

function indexMap(raw, kMap) {
  return Math.round(100 * (1 - Math.exp(-raw / kMap)));
}

export function scoreLocation(input, coefficients) {
  const publication = coefficients.publication ?? {};
  const diminishing = publication.withinCategoryDiminishing ?? DEFAULT_DIMINISHING;
  const diversity = publication.diversity ?? {
    independentTypesMinForFullBonus: 4,
  };
  const objects = (input.objects ?? []).map((object) => objectContribution(object, coefficients));
  const byCategory = new Map();
  for (const row of objects) {
    if (!byCategory.has(row.category)) byCategory.set(row.category, []);
    byCategory.get(row.category).push(row);
  }
  const categories = [...byCategory.entries()].map(([id, rows]) => {
    const { ranked, total } = diminishingTotal(rows, diminishing);
    return { id, labelRu: rows[0].labelRu, demandClass: rows[0].demandClass, cat_total: round4(total), objects: ranked };
  }).sort((left, right) => right.cat_total - left.cat_total);

  const independentCount = categories.filter((category) => category.cat_total > 0.8).length;
  const diversityFactor = 0.78 + 0.22 * Math.min(1, independentCount / (diversity.independentTypesMinForFullBonus ?? 4));
  const rawBeforeDiversity = categories.reduce((sum, category) => sum + category.cat_total, 0);
  const vziRaw = rawBeforeDiversity * diversityFactor;
  const completeness = completenessScore(input.completeness, publication);
  const published = publishVzi(vziRaw, completeness, publication);
  const kMap = numberOr(publication.K_map, 8.5);

  // The auxiliary indices must obey the same category diminishing rule.
  // Corporate/tourism are subsets of the already-diminished VZI input,
  // not a second unbounded sum of all raw POIs.
  const seasonalRaw = [...byCategory.values()].reduce((sum, rows) =>
    sum + diminishingTotal(rows.map(row => ({ contribution: row.seasonalResidual })), diminishing).total, 0);
  const corporateRaw = categories
    .filter(row => CORPORATE_CLASSES.has(row.demandClass))
    .reduce((sum, row) => sum + row.cat_total, 0) * diversityFactor;
  const tourismRaw = categories
    .filter(row => TOURISM_CLASSES.has(row.demandClass))
    .reduce((sum, row) => sum + row.cat_total, 0) * diversityFactor;

  const rings = { 1: [], 3: [], 5: [], 10: [], beyond: [] };
  for (const row of objects) rings[row.ring].push(row);
  const uniqueShareSum = objects.reduce((sum, row) => sum + row.contribution, 0);
  const publishedObjects = objects.map((row) => ({
    ...row,
    contribution: round4(row.contribution),
    shareOfRaw: uniqueShareSum > 0 ? round4(row.contribution / uniqueShareSum) : 0,
  }));

  return {
    contract: SHADOW_CONTRACT,
    id: input.id ?? null,
    address: input.address ?? null,
    objects: publishedObjects,
    categories,
    nIndependentTypes: independentCount,
    diversityFactor: round4(diversityFactor),
    vzi_raw: round4(vziRaw),
    ...published,
    completeness,
    seasonal: {
      raw: round4(seasonalRaw),
      index: indexMap(seasonalRaw, kMap),
      note: 'Not VZI. Peak residual from (1-Y).',
    },
    corporateRepeat: {
      raw: round4(corporateRaw),
      index: indexMap(corporateRaw, kMap),
      note: 'Subset of VZI from corporate_repeat / necessity_repeat categories. Diagnostic, not a second public headline.',
    },
    tourismAttractiveness: {
      raw: round4(tourismRaw),
      index: indexMap(tourismRaw, kMap),
      note: 'Tourism contribution currently inside VZI. After the business-model addendum this should stay low relative to corporateRepeat.',
    },
    rings: {
      1: rings[1].map((row) => row.name),
      3: rings[3].map((row) => row.name),
      5: rings[5].map((row) => row.name),
      10: rings[10].map((row) => row.name),
      beyond: rings.beyond.map((row) => row.name),
      uniqueContributionSum: round4(publishedObjects.reduce((sum, row) => sum + row.contribution, 0)),
      rule: 'Each object is scored once. Ring tables are filters on d_geo, not extra addends.',
    },
    accessibilityDiagnostics: objects.map((row) => ({
      name: row.name,
      d_geo: row.d_geo,
      d_walk: row.d_walk,
      d_transit_s: row.d_transit_s,
      access: row.trace.access,
      walkUnknown: row.walkUnknown,
      transitUnknown: row.transitUnknown,
      note: 'Decay uses geometric distance only. Walk/transit never replace d_geo.',
    })),
  };
}

export function compareWithV1(v2, v1 = {}) {
  return {
    address: v2.address,
    v1_public: v1.public ?? null,
    v1_evergreen: v1.evergreen ?? null,
    v1_verdict: v1.verdict ?? null,
    v1_expected_range: v1.expectedRange ?? null,
    v2_vzi: v2.vzi,
    v2_status: v2.status,
    v2_raw: v2.vzi_raw,
    v2_completeness: v2.completeness.C,
    v2_seasonal: v2.seasonal.index,
    v2_corporate: v2.corporateRepeat.index,
    v2_tourism: v2.tourismAttractiveness.index,
    note: 'V1 numbers are recorded snapshots or matrix corridors. This prototype does not rerun public scoring.',
  };
}

export function assertIsolatedFromPublicScoring(sourceText) {
  const hasEsmImport = /(?:^|\n)\s*(?:import|export)\b[\s\S]{0,300}?from\s*['"][^'"]*src\/lib\/location/m.test(sourceText);
  const hasCjsRequire = /require\(\s*['"][^'"]*src\/lib\/location/.test(sourceText);
  if (hasEsmImport || hasCjsRequire) {
    throw new Error('VZI V2 shadow prototype must not import src/lib/location');
  }
}
