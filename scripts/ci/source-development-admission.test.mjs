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
import {CONTRACT, GOVERNANCE as leafGovernance} from './routine-source-admission-policy.mjs';
import {GOVERNANCE as engineGovernance} from '../agent-os/check-demo-release.mjs';
import {readFileSync} from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const head = 'e'.repeat(40);
const base = 'b'.repeat(40);
const contract = JSON.parse(fs.readFileSync(path.join(ROOT, CONTRACT), 'utf8'));

const body690 = [
  'Release-Stage: (none)',
  'Release-Mode: development',
].join('\n');

const bodyInStage = [
  'Release-Stage: S4-G2',
  'Release-Mode: implementation',
].join('\n');

test('compare mapping rejects invalid paths, truncation, and captures rename sources', () => {
  assert.equal(changedPathsFromCompare({files:[{filename:'src/a.ts'}]}).length, 1);
  assert.equal(changedPathsFromCompare({files:[{filename:'/../evil'}]}), null);
  assert.equal(changedPathsFromCompare(null), null);
  assert.equal(changedPathsFromCompare({truncated:true, files:[{filename:'src/a.ts'}]}), null);
  const renamed = changedPathsFromCompare({
    files:[{
      filename:'docs/example.md',
      previous_filename:'.github/workflows/pr-validation.yml',
    }],
  });
  assert.deepEqual(renamed.sort(), ['.github/workflows/pr-validation.yml', 'docs/example.md'].sort());
  assert.equal(changedPathsFromCompare({files:[{filename:'src/a.ts', status:'renamed'}]}), null);
  assert.equal(changedPathsFromCompare({files:[{filename:'src/a.ts', status:'copied'}]}), null);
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

test('dispatcher-only governance patch requires CONTRACT-CHANGE not RELEASE-EXCEPTION', () => {
  const verdict = assessSourceDevelopmentAdmission({
    contract,
    changed:['scripts/ci/ephemeral-dispatcher.mjs'],
    prNumber:693,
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

test('in-stage milestone file with null requiredApproval is not routine-source', () => {
  const changed = ['src/app/dashboard/booking-ops/page.tsx'];
  const verdict = assessSourceDevelopmentAdmission({
    contract, changed, prNumber:694, prBody:bodyInStage, headSha:head, baseHasContract:true,
  });
  assert.equal(verdict.admit, false);
  assert.equal(verdict.reason, 'CURRENT_MILESTONE_SCOPED');
});

test('package.json and workflow paths fail closed even in development mode', () => {
  for (const changed of [
    ['package.json'],
    ['.github/workflows/pr-validation.yml'],
    ['scripts/strigunov4/execution-adapters/host-authority.mjs'],
  ]) {
    const verdict = assessSourceDevelopmentAdmission({
      contract, changed, prNumber:695, prBody:body690, headSha:head, baseHasContract:true,
    });
    assert.equal(verdict.admit, false, changed.join(','));
  }
});

test('rename concealment on governed path denies admission', () => {
  const verdict = assessSourceDevelopmentAdmission({
    contract,
    changed:['docs/agent-os/AUTONOMY_POLICY.md', 'src/app/page.tsx'],
    prNumber:696,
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
  assert.match(bad.reason, /CONTRACT-CHANGE/);
});

test('github rename concealing governed path denies via full compare inventory', () => {
  const contractB64 = Buffer.from(JSON.stringify(contract)).toString('base64');
  const conceal = 'f'.repeat(40);
  const pages = {
    'repos/ASI-integration/asi-landing/pulls/698': {
      head:{sha:conceal, repo:{full_name:'ASI-integration/asi-landing'}},
      base:{ref:'main', sha:base},
      body:body690,
    },
    [`repos/ASI-integration/asi-landing/compare/${base}...${conceal}`]: {
      files:[{
        filename:'docs/example.md',
        previous_filename:'scripts/ci/ephemeral-dispatcher.mjs',
        status:'renamed',
      }],
    },
    [`repos/ASI-integration/asi-landing/contents/${CONTRACT}?ref=${base}`]: {
      encoding:'base64', content:contractB64,
    },
  };
  const verdict = assessRoutineSourceFromGithub({get:(route) => pages[route] ?? null},
    'ASI-integration/asi-landing', 698, conceal);
  assert.equal(verdict.admit, false);
  assert.match(verdict.reason, /CONTRACT-CHANGE/);
});

test('leaf GOVERNANCE set matches check-demo-release', () => {
  const leaf = [...leafGovernance].sort();
  const engine = [...engineGovernance].sort();
  assert.deepEqual(leaf, engine);
});

test('github compare truncation fails closed', () => {
  const contractB64 = Buffer.from(JSON.stringify(contract)).toString('base64');
  const get = (route) => ({
    'repos/ASI-integration/asi-landing/pulls/697': {
      head:{sha:head, repo:{full_name:'ASI-integration/asi-landing'}},
      base:{ref:'main', sha:base},
      body:body690,
    },
    [`repos/ASI-integration/asi-landing/compare/${base}...${head}`]: {
      truncated:true,
      files:[{filename:'src/app/page.tsx'}],
    },
    [`repos/ASI-integration/asi-landing/contents/${CONTRACT}?ref=${base}`]: {
      encoding:'base64', content:contractB64,
    },
  }[route] ?? null);
  const verdict = assessRoutineSourceFromGithub({get}, 'ASI-integration/asi-landing', 697, head);
  assert.equal(verdict.admit, false);
  assert.equal(verdict.reason, 'COMPARE_INVALID');
});

test('install package lists admission leaf modules', () => {
  const installer = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'install-ephemeral-dispatcher.sh'), 'utf8');
  assert.match(installer, /source-development-admission\.mjs/);
  assert.match(installer, /routine-source-admission-policy\.mjs/);
});