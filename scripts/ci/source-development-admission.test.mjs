import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  assessSourceDevelopmentAdmission,
  assessRoutineSourceFromGithub,
  changedPathsFromCompare,
} from './source-development-admission.mjs';
import {CONTRACT} from '../agent-os/check-demo-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const head = 'e'.repeat(40);
const base = 'b'.repeat(40);
const contract = JSON.parse(fs.readFileSync(path.join(ROOT, CONTRACT), 'utf8'));

const body690 = [
  'Release-Stage: (none)',
  'Release-Mode: development',
].join('\n');

test('compare mapping rejects invalid paths', () => {
  assert.equal(changedPathsFromCompare({files:[{filename:'src/a.ts'}]}).length, 1);
  assert.equal(changedPathsFromCompare({files:[{filename:'/../evil'}]}), null);
  assert.equal(changedPathsFromCompare(null), null);
});

test('690-like development UX paths admit routine-source offline', () => {
  const changed = ['src/app/page.tsx', 'src/components/Foo.tsx'];
  const verdict = assessSourceDevelopmentAdmission({
    contract, changed, prNumber:690, prBody:body690, headSha:head, baseHasContract:true,
  });
  assert.equal(verdict.admit, true);
  assert.equal(verdict.admission, 'routine-source');
  assert.equal(verdict.gate.status, 'SOURCE_DEVELOPMENT_ONLY');
});

test('governance and ci-policy paths stay blocked without owner comment', () => {
  const policyChanged = [
    'scripts/ci/ephemeral-dispatcher.mjs',
    'scripts/ci/source-development-admission.mjs',
    'docs/agent-os/RELEASE-GOVERNANCE.md',
  ];
  const verdict = assessSourceDevelopmentAdmission({
    contract,
    changed:policyChanged,
    prNumber:691,
    prBody:'Release-Mode: implementation\nRelease-Stage: S4-G2',
    headSha:head,
    baseHasContract:true,
  });
  assert.equal(verdict.admit, false);
  assert.match(verdict.reason, /APPROVAL_REQUIRED:CONTRACT-CHANGE/);
});

test('development mode with protected path fails closed', () => {
  const verdict = assessSourceDevelopmentAdmission({
    contract,
    changed:['src/app/api/foo/route.ts'],
    prNumber:692,
    prBody:body690,
    headSha:head,
    baseHasContract:true,
  });
  assert.equal(verdict.admit, false);
});

test('github fixture admits development and denies governance', () => {
  const contractB64 = Buffer.from(JSON.stringify(contract)).toString('base64');
  const pages = {
    'repos/ASI-integration/asi-landing/pulls/690': {
      head:{sha:head, repo:{full_name:'ASI-integration/asi-landing'}},
      base:{ref:'main', sha:base},
      body:body690,
    },
    [`repos/ASI-integration/asi-landing/compare/${base}...${head}`]: {
      files:[{filename:'src/landing/Hero.tsx'}, {filename:'tests/hero.test.ts'}],
    },
    [`repos/ASI-integration/asi-landing/contents/${CONTRACT}?ref=${base}`]: {
      encoding:'base64', content:contractB64,
    },
  };
  const headGov = 'c'.repeat(40);
  pages['repos/ASI-integration/asi-landing/pulls/691'] = {
    head:{sha:headGov, repo:{full_name:'ASI-integration/asi-landing'}},
    base:{ref:'main', sha:base},
    body:'Release-Mode: implementation\nRelease-Stage: S4-G2',
  };
  pages[`repos/ASI-integration/asi-landing/compare/${base}...${headGov}`] = {
    files:[{filename:'scripts/ci/ephemeral-dispatcher.mjs'}],
  };
  const get = (route) => pages[route] ?? null;
  const ok = assessRoutineSourceFromGithub({get}, 'ASI-integration/asi-landing', 690, head);
  assert.equal(ok.admit, true);
  const bad = assessRoutineSourceFromGithub({get}, 'ASI-integration/asi-landing', 691, headGov);
  assert.equal(bad.admit, false);
});