#!/usr/bin/env node
/**
 * Read-only STR product canon drift check. No network, no secrets, 0 ₽.
 * Missing owner JSON on CI/server is fallback, not a release bypass.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pointerPath = path.join(repoRoot, 'docs/STR_PRODUCT_CANON.pointer.json');
const mdPath = path.join(repoRoot, 'docs/STR_PRODUCT_CANON.md');
const jsonCandidates = [
  'D:\\ASI-Workspace\\STR_PRODUCT_CANON.json',
  '/mnt/d/ASI-Workspace/STR_PRODUCT_CANON.json',
];

const REQUIRED_TITLES = [
  'Анализ локации',
  'Коммуникации с гостями',
  'Управление бронированиями',
  'Менеджер каналов ASI',
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fail(message, extra = {}) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: message, ...extra }, null, 2)}\n`);
  process.exit(1);
}

if (!fs.existsSync(pointerPath) || !fs.existsSync(mdPath)) {
  fail('CANON_UNAVAILABLE', { pointerPath, mdPath });
}

const pointer = readJson(pointerPath);
const md = fs.readFileSync(mdPath, 'utf8');
const mdRevision = (md.match(/\*\*JSON_REVISION:\*\*\s+`([^`]+)`/) || [])[1];
if (!mdRevision) fail('CANON_UNAVAILABLE', { reason: 'JSON_REVISION header missing' });
if (mdRevision !== pointer.revision) {
  fail('CANON_DRIFT', { pointerRevision: pointer.revision, mdRevision });
}

const missing = REQUIRED_TITLES.filter((title) => !md.includes(title));
if (missing.length) fail('PUBLIC_PRODUCTS_MISSING', { missing });

const publicSection = md.slice(md.indexOf('## 2. '), md.indexOf('## 3. '));
if (!publicSection.includes('### P2. Коммуникации с гостями')) {
  fail('COMMUNICATIONS_NOT_PUBLIC_PRODUCT');
}
if (/### P[0-9]+\. Защита и подмена/.test(publicSection)) {
  fail('FORBIDDEN_PUBLIC_PRODUCT', { title: 'Защита и подмена' });
}

let canonRead = 'CANON_REPO_FALLBACK';
let jsonRevision = null;
const jsonPath = jsonCandidates.find((candidate) => fs.existsSync(candidate));
if (jsonPath) {
  const json = readJson(jsonPath);
  jsonRevision = json.revision;
  if (json.revision !== pointer.revision) {
    fail('CANON_DRIFT', { jsonPath, jsonRevision: json.revision, pointerRevision: pointer.revision });
  }
  const jsonTitles = (json.public_products || []).map((item) => item.title);
  const jsonMissing = REQUIRED_TITLES.filter((title) => !jsonTitles.includes(title));
  if (jsonMissing.length) fail('JSON_PUBLIC_PRODUCTS_MISSING', { jsonMissing });
  canonRead = 'CANON_READ';
}

process.stdout.write(`${JSON.stringify({
  ok: true,
  CANON_READ: canonRead,
  revision: pointer.revision,
  jsonPath: jsonPath || null,
  jsonRevision,
  public_products: pointer.public_products,
  not_execution_authority: true,
}, null, 2)}\n`);
