#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
// Ported from PR #696; blob 2929637737ad0a1a613f93fbe41fe9b6ebe88d05. Only import/fixture paths changed.
import { fileURLToPath } from 'node:url';
import {
  accessFactor,
  assertIsolatedFromPublicScoring,
  compareWithV1,
  decayGeo,
  diminishingTotal,
  objectContribution,
  ringOf,
  scoreLocation,
  v1Decay,
} from '../vzi-v2-core.mjs';

const here = fileURLToPath(import.meta.url);
const coefficients = JSON.parse(fs.readFileSync(path.join(path.dirname(here), '../vzi-v2-coefficients.json'), 'utf8'));
coefficients.byId = new Map(coefficients.categories.map(category => [category.id, category]));
const engineSource = fs.readFileSync(path.join(path.dirname(here), '../vzi-v2-core.mjs'), 'utf8');

test('shadow prototype stays isolated from public location scoring', () => {
  assertIsolatedFromPublicScoring(engineSource);
  assert.equal(/from ['"][^'"]*src\/lib\/location/.test(engineSource), false);
});

test('coefficients are marked as design-only and configurable', () => {
  assert.match(String(coefficients.status), /DESIGN_ONLY|NOT_WIRED/);
  assert.equal(coefficients.costRub, 0);
  const airport = coefficients.byId.get('airport');
  assert.equal(typeof airport.W, 'number');
  assert.equal(typeof airport.D0_m, 'number');
  assert.equal(typeof airport.p, 'number');
  assert.ok(!coefficients.byId.has('metro'));
});

test('per-category decay keeps airport at 5 km comparable to a federal hospital at 1 km', () => {
  const hospital = coefficients.byId.get('medical_federal');
  const airport = coefficients.byId.get('airport');
  const hospitalDecay = decayGeo(1000, hospital);
  const airportDecay = decayGeo(5000, airport);
  assert.ok(hospitalDecay > 0.7);
  assert.ok(airportDecay > 0.7);
  assert.ok(v1Decay(5000) < 0.05);
  const hospitalContrib = objectContribution(
    { name: 'hospital', category: 'medical_federal', d_geo: 1000 },
    coefficients,
  ).contribution;
  const airportContrib = objectContribution(
    { name: 'airport', category: 'airport', d_geo: 5000 },
    coefficients,
  ).contribution;
  assert.ok(Math.abs(hospitalContrib - airportContrib) < 1.2);
  assert.equal(decayGeo(50000, airport), 0);
});

test('geometric decay and walk access are separate', () => {
  const direct = objectContribution(
    { name: 'direct', category: 'medical_federal', d_geo: 400, d_walk: 400 },
    coefficients,
  );
  const detour = objectContribution(
    { name: 'detour', category: 'medical_federal', d_geo: 400, d_walk: 1600 },
    coefficients,
  );
  const unknownWalk = accessFactor({ d_geo: 400 });
  assert.equal(direct.trace.decay, detour.trace.decay);
  assert.equal(direct.trace.access, 1);
  assert.equal(detour.trace.access, 0.35);
  assert.ok(detour.contribution < direct.contribution);
  assert.equal(unknownWalk.walkUnknown, true);
  assert.equal(unknownWalk.access, 1);
});

test('rings list unique objects and do not double-count', () => {
  const scored = scoreLocation({
    objects: [
      { name: 'near', category: 'business_cbd', d_geo: 300 },
      { name: 'mid', category: 'railway_major', d_geo: 2200 },
      { name: 'far', category: 'airport', d_geo: 12000 },
    ],
  }, coefficients);
  assert.deepEqual(scored.rings[1], ['near']);
  assert.deepEqual(scored.rings[3], ['mid']);
  assert.deepEqual(scored.rings.beyond, ['far']);
  const listed = [...scored.rings[1], ...scored.rings[3], ...scored.rings[5], ...scored.rings[10], ...scored.rings.beyond];
  assert.equal(listed.length, scored.objects.length);
  assert.ok(
    Math.abs(scored.rings.uniqueContributionSum - scored.objects.reduce((sum, row) => sum + row.contribution, 0)) < 1e-9,
  );
  assert.equal(ringOf(999), 1);
  assert.equal(ringOf(1001), 3);
});

test('each object exposes a full contribution trace', () => {
  const scored = scoreLocation({
    address: 'trace',
    objects: [{ name: 'Пулково', category: 'airport', d_geo: 8000, S: 1, Sig: 1 }],
    completeness: { sources: 1, allowlist: 1, geocode: 1 },
  }, coefficients);
  const row = scored.objects[0];
  assert.equal(row.shareOfRaw, 1);
  for (const key of ['W', 'S', 'Sig', 'L', 'Y', 'R', 'base', 'decay', 'access', 'confidence']) {
    assert.equal(typeof row.trace[key], 'number');
  }
  assert.match(row.trace.formula, /d_geo/);
  assert.equal(row.transitUnknown, true);
});

test('low completeness unpublishes VZI instead of printing a weak-demand score', () => {
  const incomplete = scoreLocation({
    objects: [],
    completeness: { sources: 0.1, allowlist: 0.1, geocode: 0.2 },
  }, coefficients);
  const emptyComplete = scoreLocation({
    objects: [],
    completeness: { sources: 1, allowlist: 1, geocode: 1 },
  }, coefficients);
  assert.equal(incomplete.vzi, null);
  assert.equal(incomplete.status, 'insufficient_data');
  assert.equal(emptyComplete.vzi, 0);
  assert.equal(emptyComplete.status, 'published');
});

test('V1 comparison uses recorded snapshots and does not call public scoring', () => {
  const fixtures = JSON.parse(fs.readFileSync(path.join(path.dirname(here), '../__fixtures__/vzi-v2-shadow-cases.json'), 'utf8'));
  const tverskaya = fixtures.cases.find((item) => item.id === 'tverskaya_7');
  const scored = scoreLocation(tverskaya, coefficients);
  const comparison = compareWithV1(scored, tverskaya.v1);
  assert.equal(comparison.v1_public, 45);
  assert.equal(typeof comparison.v2_vzi, 'number');
  assert.ok(comparison.v2_vzi > comparison.v1_public);
  assert.match(comparison.note, /does not rerun public scoring/);
});

test('Maryino stays a weak overnight location when metro is omitted', () => {
  const fixtures = JSON.parse(fs.readFileSync(path.join(path.dirname(here), '../__fixtures__/vzi-v2-shadow-cases.json'), 'utf8'));
  const maryino = scoreLocation(fixtures.cases.find((item) => item.id === 'maryino_153'), coefficients);
  const tverskaya = scoreLocation(fixtures.cases.find((item) => item.id === 'tverskaya_7'), coefficients);
  assert.ok(maryino.vzi < 20);
  assert.ok(tverskaya.vzi - maryino.vzi > 30);
});

test('Sochi beach seasonal residual is stronger than VZI contribution', () => {
  const fixtures = JSON.parse(fs.readFileSync(path.join(path.dirname(here), '../__fixtures__/vzi-v2-shadow-cases.json'), 'utf8'));
  const sochi = scoreLocation(fixtures.cases.find((item) => item.id === 'sochi_kurortny_50'), coefficients);
  assert.ok(sochi.seasonal.raw > sochi.objects[0].contribution);
  assert.ok(sochi.vzi < 20);
});

test('repeat coefficient R is taken from JSON and remains overridable without code changes', () => {
  const base = objectContribution({ name: 'cbd', category: 'business_cbd', d_geo: 300 }, coefficients);
  const expectedR = coefficients.byId.get('business_cbd').R ?? 1;
  const halved = objectContribution(
    { name: 'cbd', category: 'business_cbd', d_geo: 300, R: expectedR / 2 },
    coefficients,
  );
  assert.equal(base.trace.R, expectedR);
  assert.ok(Math.abs(halved.contribution * 2 - base.contribution) < 1e-9);
});

test('high tourism attractiveness does not automatically outrank a CBD at comparable distance', () => {
  const unesco = objectContribution(
    { name: 'unesco', category: 'attraction_unesco', d_geo: 650 },
    coefficients,
  );
  const cbd = objectContribution(
    { name: 'cbd', category: 'business_cbd', d_geo: 350 },
    coefficients,
  );
  assert.equal(unesco.demandClass, 'tourism');
  assert.equal(cbd.demandClass, 'corporate_repeat');
  assert.ok(cbd.contribution > unesco.contribution);
  const fixtures = JSON.parse(fs.readFileSync(path.join(path.dirname(here), '../__fixtures__/vzi-v2-shadow-cases.json'), 'utf8'));
  const tverskaya = scoreLocation(fixtures.cases.find((item) => item.id === 'tverskaya_7'), coefficients);
  const nevsky = scoreLocation(fixtures.cases.find((item) => item.id === 'nevsky_28'), coefficients);
  const presnenskaya = scoreLocation(fixtures.cases.find((item) => item.id === 'presnenskaya_12'), coefficients);
  assert.ok(tverskaya.corporateRepeat.index >= tverskaya.tourismAttractiveness.index);
  assert.ok(presnenskaya.vzi > nevsky.vzi);
});


test('same-category density has bounded marginal influence without changing the first four weights', () => {
  const rows = Array.from({ length: 1000 }, () => ({ contribution: 1 }));
  assert.ok(Math.abs(diminishingTotal(rows.slice(0, 4)).total - 1.73) < 1e-10);
  assert.ok(diminishingTotal(rows).total < 1.784);
  assert.ok(diminishingTotal(rows.slice(0, 10)).total > 1.73);
});

test('auxiliary corporate and tourism indices are bounded subsets of VZI', () => {
  const objects = Array.from({ length: 200 }, (_, i) => ({
    id: 'office-' + i, name: 'office-' + i, category: 'business_cbd', d_geo: 500,
  }));
  const r = scoreLocation({ objects, completeness: { sources: 1, allowlist: 1, geocode: 1 } }, coefficients);
  assert.ok(r.vzi < 85);
  assert.ok(r.corporateRepeat.raw <= r.vzi_raw + 0.0001);
  assert.equal(r.tourismAttractiveness.raw, 0);
  assert.ok(r.seasonal.index < 50);
});
