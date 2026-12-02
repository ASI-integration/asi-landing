/**
 * Read-only transport mirror of release governance SOURCE_DEVELOPMENT_ONLY.
 * Never grants merge, deploy, EXECUTE, budgets, or standing authority.
 */
import {CONTRACT, checkPr, requiredApproval} from '../agent-os/check-demo-release.mjs';

const SHA = /^[a-f0-9]{40}$/;
const REPO = 'ASI-integration/asi-landing';

function decodeContent(payload) {
  if (!payload || payload.encoding !== 'base64' || typeof payload.content !== 'string') return null;
  return Buffer.from(payload.content.replace(/\n/g, ''), 'base64').toString('utf8');
}

export function changedPathsFromCompare(compare) {
  if (!compare || !Array.isArray(compare.files)) return null;
  const paths = [];
  for (const file of compare.files) {
    const name = file?.filename;
    if (typeof name !== 'string' || name.startsWith('/') || name.includes('..')) return null;
    paths.push(name);
  }
  return paths.length > 0 ? paths : null;
}

export function assessSourceDevelopmentAdmission({
  contract,
  changed,
  prNumber,
  prBody,
  headSha,
  baseHasContract = true,
}) {
  if (contract === null || contract === undefined) {
    return Object.freeze({admit:false, reason:'CONTRACT_MISSING'});
  }
  if (!Array.isArray(changed) || changed.length === 0) {
    return Object.freeze({admit:false, reason:'CHANGE_PATHS_MISSING'});
  }
  if (!Number.isSafeInteger(prNumber) || prNumber <= 0 || typeof prBody !== 'string' || !SHA.test(headSha || '')) {
    return Object.freeze({admit:false, reason:'PR_CONTEXT_INVALID'});
  }
  try {
    const approval = requiredApproval({contract, changed, prNumber, prBody, headSha});
    if (approval !== null) {
      return Object.freeze({admit:false, reason:`APPROVAL_REQUIRED:${approval}`});
    }
    const gate = checkPr({
      contract, changed, prNumber, prBody, headSha, baseHasContract, ownerApproval:false,
    });
    if (gate.status !== 'SOURCE_DEVELOPMENT_ONLY' || gate.authority !== 'NONE') {
      return Object.freeze({admit:false, reason:gate.status || 'NOT_SOURCE_DEVELOPMENT'});
    }
    return Object.freeze({admit:true, reason:'ROUTINE_SOURCE', admission:'routine-source', gate});
  } catch (error) {
    return Object.freeze({admit:false, reason:error?.message || 'ASSESSMENT_FAILED'});
  }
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
  const pull = api.get(`repos/${repo}/pulls/${prNumber}`);
  if (pull?.head?.sha !== headSha || pull?.base?.ref !== 'main' || pull?.head?.repo?.full_name !== repo) {
    return Object.freeze({admit:false, reason:'PR_HEAD_MISMATCH'});
  }
  const baseSha = pull?.base?.sha;
  if (!SHA.test(baseSha || '')) return Object.freeze({admit:false, reason:'PR_BASE_INVALID'});
  const compare = api.get(`repos/${repo}/compare/${baseSha}...${headSha}`);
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
  return assessSourceDevelopmentAdmission({
    contract,
    changed,
    prNumber,
    prBody: pull.body || '',
    headSha,
    baseHasContract,
  });
}