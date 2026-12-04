import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const check = path.join(here, 'check.mjs');

function run() {
  return spawnSync(process.execPath, [check], { encoding: 'utf8', cwd: repoRoot });
}

test('canon check passes and keeps four public products', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.revision, '2026-12-04.1');
  assert.deepEqual(payload.public_products, [
    'str_location_finder',
    'guest_communications',
    'booking_management',
    'channel_manager',
  ]);
  assert.equal(payload.not_execution_authority, true);
});

test('markdown does not sell protection as a public product', () => {
  const md = fs.readFileSync(path.join(repoRoot, 'docs/STR_PRODUCT_CANON.md'), 'utf8');
  const publicSection = md.slice(md.indexOf('## 2. '), md.indexOf('## 3. '));
  assert.match(publicSection, /Коммуникации с гостями/);
  assert.match(publicSection, /Менеджер каналов ASI/);
  assert.doesNotMatch(publicSection, /### P[0-9]+\. Защита и подмена/);
});
