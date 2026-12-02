/**
 * Read-only transport mirror of SOURCE_DEVELOPMENT_ONLY admission.
 * Policy predicates live in routine-source-admission-policy.mjs (leaf, no Engine imports).
 */
import {CONTRACT, assessRoutineSourcePolicy} from './routine-source-admission-policy.mjs';

const SHA = /^[a-f0-9]{40}$/;
const REPO = 'ASI-integration/asi-landing';

export {CONTRACT};

function decodeContent(payload) {
  if (!payload || payload.encoding !== 'base64' || typeof payload.content !== 'string') return null;
  return Buffer.from(payload.content.replace(/\n/g, ''), 'base64').toString('utf8');
}

/**
 * Fail-closed compare → path inventory (both rename endpoints, no truncation).
 */
export function changedPathsFromCompare(compare) {
  if (!compare || compare.truncated === true) return null;
  if (!Array.isArray(compare.files)) return null;
  const paths = [];
  const seen = new Set();
  for (const file of compare.files) {
    const status = file?.status;
    if ((status === 'renamed' || status === 'copied') && typeof file?.previous_filename !== 'string') {
      return null;
    }
    const names = [];
    if (typeof file?.filename === 'string') names.push(file.filename);
    if (typeof file?.previous_filename === 'string') names.push(file.previous_filename);
    if (names.length === 0) return null;
    for (const name of names) {
      if (typeof name !== 'string' || name.startsWith('/') || name.includes('..')) return null;
      if (seen.has(name)) continue;
      seen.add(name);
      paths.push(name);
    }
  }
  return paths.length > 0 ? paths : null;
}

export function assessSourceDevelopmentAdmission(input) {
  return assessRoutineSourcePolicy(input);
}

/**
 * GitHub read-only poll helper for the ephemeral dispatcher.
 * Any API ambiguity fails closed (no boot).
 */
export function assessRoutineSourceFromGithub(api, repo, prNumber, headSha) {
  if (repo !== REPO || !api || typeof api.get !== 'function') {
    return Object.freeze({admit:false, reason:'API_CONTEXT_INVALID'});
  }
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0 || !SHA.test(headSha || '')) {
    return Object.freeze({admit:false, reason:'PR_CONTEXT_INVALID'});
  }
  let pull;
  try {
    pull = api.get(`repos/${repo}/pulls/${prNumber}`);
  } catch {
    return Object.freeze({admit:false, reason:'PR_READ_FAILED'});
  }
  if (pull?.head?.sha !== headSha || pull?.base?.ref !== 'main' || pull?.head?.repo?.full_name !== repo) {
    return Object.freeze({admit:false, reason:'PR_HEAD_MISMATCH'});
  }
  const baseSha = pull?.base?.sha;
  if (!SHA.test(baseSha || '')) return Object.freeze({admit:false, reason:'PR_BASE_INVALID'});
  let compare;
  try {
    compare = api.get(`repos/${repo}/compare/${baseSha}...${headSha}`);
  } catch {
    return Object.freeze({admit:false, reason:'COMPARE_INVALID'});
  }
  const changed = changedPathsFromCompare(compare);
  if (!changed) return Object.freeze({admit:false, reason:'COMPARE_INVALID'});
  let contract = null;
  let baseHasContract = false;
  try {
    const payload = api.get(`repos/${repo}/contents/${CONTRACT}?ref=${baseSha}`);
    const raw = decodeContent(payload);
    if (raw) {
      contract = JSON.parse(raw);
      baseHasContract = true;
    }
  } catch {
    return Object.freeze({admit:false, reason:'CONTRACT_READ_FAILED'});
  }
  return assessRoutineSourcePolicy({
    contract,
    changed,
    prNumber,
    prBody: pull.body || '',
    headSha,
    baseHasContract,
  });
}