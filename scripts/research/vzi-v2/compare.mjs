#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareWithV1,
  defaultCoefficientsPath,
  loadCoefficients,
  repoRootFromHere,
  scoreLocation,
} from './engine.mjs';

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) return fallback;
  return process.argv[index + 1];
}

const here = fileURLToPath(import.meta.url);
const root = repoRootFromHere(here);
const coefficientsPath = path.resolve(argument('--coefficients', defaultCoefficientsPath(root)));
const fixturesPath = path.resolve(
  argument('--fixtures', path.join(path.dirname(here), 'fixtures/shadow-cases.json')),
);

const coefficients = loadCoefficients(coefficientsPath);
const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
const rows = (fixtures.cases ?? []).map((fixture) => {
  const scored = scoreLocation(fixture, coefficients);
  return {
    comparison: compareWithV1(scored, fixture.v1 ?? {}),
    contributions: scored.objects.map((object) => ({
      name: object.name,
      category: object.category,
      d_geo: object.d_geo,
      ring: object.ring,
      contribution: object.contribution,
      shareOfRaw: object.shareOfRaw,
      trace: object.trace,
    })),
    completeness: scored.completeness,
    seasonal: scored.seasonal,
    corporateRepeat: scored.corporateRepeat,
    tourismAttractiveness: scored.tourismAttractiveness,
    rings: scored.rings,
  };
});

const report = {
  generatedAt: new Date().toISOString().slice(0, 10),
  costRub: 0,
  publicScoringUnchanged: true,
  coefficientsPath: path.relative(root, coefficientsPath).replaceAll('\\', '/'),
  coefficientsStatus: coefficients.status ?? 'DESIGN_ONLY',
  coefficientsNotEmpiricallyConfirmed: true,
  rows,
};

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write('VZI V2 shadow comparison (recorded V1 vs isolated V2). Coefficients are not empirically confirmed.\n');
  process.stdout.write(`${'address'.padEnd(42)} ${'V1'.padStart(6)} ${'V2'.padStart(6)} ${'C'.padStart(5)} ${'corp'.padStart(5)} ${'tour'.padStart(5)} ${'season'.padStart(6)}\n`);
  for (const row of rows) {
    const item = row.comparison;
    const address = String(item.address ?? item.v2_status ?? '').slice(0, 41).padEnd(42);
    const v1 = String(item.v1_public ?? '—').padStart(6);
    const v2 = String(item.v2_vzi ?? item.v2_status).padStart(6);
    process.stdout.write(
      `${address} ${v1} ${v2} ${String(item.v2_completeness).padStart(5)} ${String(item.v2_corporate).padStart(5)} ${String(item.v2_tourism).padStart(5)} ${String(item.v2_seasonal).padStart(6)}\n`,
    );
  }
}
