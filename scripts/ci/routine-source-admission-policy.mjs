/**
 * Leaf transport classifier for routine-source admission.
 * Must not import check-demo-release, standing, host-authority, or publisher code.
 * Predicate set mirrors requiredApproval + checkPr development branch in check-demo-release.mjs.
 */
export const CONTRACT = 'docs/agent-os/releases/strigunov4-demo.json';

export const OWNER_BASELINE_PATHS = new Set([
  'docs/agent-os/owner-security-baseline.json',
  'docs/agent-os/OWNER-SECURITY-LEVEL.md',
  'docs/agent-os/AUTONOMY_POLICY.md',
  '.github/CODEOWNERS',
  'scripts/agent-os/verify-owner-security-baseline.mjs',
  'scripts/agent-os/__tests__/owner-security-baseline.test.mjs',
]);

/** Keep in sync with GOVERNANCE in scripts/agent-os/check-demo-release.mjs */
export const GOVERNANCE = new Set([
  CONTRACT, ...OWNER_BASELINE_PATHS, 'scripts/agent-os/check-demo-release.mjs',
  'scripts/agent-os/__tests__/demo-release.test.mjs',
  '.github/workflows/pr-validation.yml',
  '.github/workflows/asi-release-governance.yml',
  'docs/agent-os/WORKFLOW.md', 'docs/agent-os/DEFINITION_OF_DONE.md',
  'docs/agent-os/RELEASE-GOVERNANCE.md',
  'AGENTS.md', '.github/PULL_REQUEST_TEMPLATE.md',
  'scripts/ci/ephemeral-dispatcher.mjs',
  'scripts/ci/source-development-admission.mjs',
  'scripts/ci/routine-source-admission-policy.mjs',
]);

const SHA = /^[a-f0-9]{40}$/;

function must(ok, label) {
  if (!ok) throw new Error(label);
}

function fields(body) {
  must(typeof body === 'string' && body.length < 200000, 'PR_BODY');
  const get = key => {
    const m = body.match(new RegExp('^' + key + ':\\s*(\\S+)\\s*$', 'im'));
    return m?.[1] || '';
  };
  return {
    stage: get('Release-Stage'),
    mode: get('Release-Mode'),
    iteration: get('Release-Diagnostic-Iteration'),
  };
}

function developmentPath(p) {
  if (typeof p !== 'string' || p.includes('\\') || /[\x00-\x1f\x7f]/.test(p)) return false;
  if (!/^(?:src\/|tests\/|docs\/|scripts\/strigunov4\/)/.test(p)) return false;
  if (/^src\/(?:app|pages)\/api\//.test(p) ||
      /^src\/(?:middleware|instrumentation)\.[cm]?[jt]sx?$/.test(p) ||
      /\/(?:route|middleware|instrumentation)\.[cm]?[jt]sx?$/.test(p) ||
      /(?:^|\/)(?:auth|security|payment|payments|billing|webhook|migrations?|permissions?)(?:\/|\.|-|$)/i.test(p)) return false;
  if (p.startsWith('docs/agent-os/') || p.startsWith('scripts/strigunov4/execution-adapters/')) return false;
  if (p.startsWith('scripts/strigunov4/') &&
      !/^scripts\/strigunov4\/(?:test_[A-Za-z0-9_-]+\.py|[A-Za-z0-9_-]+\.test\.mjs)$/.test(p)) return false;
  if (/(?:^|[\/-])(?:\.env[^/]*|secrets?|credentials?|private-keys?|deploy(?:ment)?|production|publisher|authority|budget|owner-gate|release-governance)(?:\/|\.|-|$)/i.test(p)) return false;
  if (/\.(?:pem|key|p12|pfx|env)$/i.test(p)) return false;
  return true;
}

function routineStagePath(stageId, p) {
  return stageId === 'S4-G2' &&
    /^scripts\/strigunov4\/execution-adapters\/(?:host-checks(?:\.test)?|beget-host\.test|beget-staged-install\.test)\.mjs$/.test(p);
}

function ordinaryChangePath(p) {
  if (typeof p !== 'string' || p.includes('\\') || /[\x00-\x1f\x7f]/.test(p)) return false;
  if (!/^(?:src\/|tests\/|docs\/|scripts\/acceptance\/)/.test(p)) return false;
  if (GOVERNANCE.has(p) || OWNER_BASELINE_PATHS.has(p)) return false;
  if (/(?:^|\/)(?:auth|security|permission|payment|billing|finance|financial|migration|infrastructure|infra|deploy|production|release|secrets?|credentials?|owner-gate)(?:\/|\.|-|$)/i.test(p)) return false;
  if (/^src\/(?:app|pages)\/api\//.test(p) || /\/(?:route|middleware|instrumentation)\.[cm]?[jt]sx?$/.test(p)) return false;
  return !/(?:^|\/)(?:\.env[^/]*|.*\.(?:pem|key|p12|pfx))$/.test(p);
}

export function requiredApprovalLeaf({contract, changed, prNumber, prBody, headSha}) {
  if (changed.some(p => GOVERNANCE.has(p) && !OWNER_BASELINE_PATHS.has(p)))
    return 'CONTRACT-CHANGE';
  if (changed.some(p => OWNER_BASELINE_PATHS.has(p)))
    return 'SECURITY-BASELINE-CHANGE';
  if (prNumber <= contract.transition.legacyPrMax) {
    return [502, 508, 509].includes(prNumber) &&
      contract.transition.legacyHeads[String(prNumber)] === headSha
      ? null : 'RELEASE-EXCEPTION';
  }
  const f = fields(prBody || '');
  if (f.mode === 'development' && changed.every(developmentPath)) return null;
  const next = contract.stages?.find(s => s.status !== 'ACCEPTED')?.id;
  const stage = contract.stages?.find(s => s.id === f.stage);
  if (!stage || stage.id !== next ||
      !['implementation', 'diagnostic', 'acceptance'].includes(f.mode) ||
      changed.some(p => ![...stage.files, ...(stage.plannedFiles || [])].includes(p) && !routineStagePath(stage.id, p))) {
    return 'RELEASE-EXCEPTION';
  }
  if (changed.every(ordinaryChangePath)) return null;
  return null;
}

export function checkPrLeaf({contract, changed, prNumber, prBody, headSha, baseHasContract}) {
  must(Number.isSafeInteger(prNumber) && prNumber > 0 && SHA.test(headSha), 'PR_ID');
  must(Array.isArray(changed) && changed.length > 0 &&
       changed.every(p => typeof p === 'string' && !p.startsWith('/') && !p.includes('..')),
       'PR_CHANGE_PATHS');
  const governanceChanged = changed.some(p => GOVERNANCE.has(p));
  if (!baseHasContract) {
    must(changed.every(p => GOVERNANCE.has(p)) && changed.includes(CONTRACT),
         'BOOTSTRAP_MUST_ONLY_TOUCH_GOVERNANCE');
    return {status:'BOOTSTRAP_REQUIRES_OWNER_MERGE', stage:null, authority:null};
  }
  if (prNumber <= contract.transition.legacyPrMax) {
    const scopedLegacy = [502, 508, 509].includes(prNumber);
    if (scopedLegacy && contract.transition.legacyHeads[String(prNumber)] === headSha) {
      return {status:'EXISTING_DEMO_PR_GRANDFATHERED', stage:null, authority:null};
    }
    return {status:'OWNER_ATTESTED_LEGACY_EXCEPTION', stage:null, authority:null};
  }
  if (governanceChanged) {
    return {status:'OWNER_ATTESTED_GOVERNANCE_CHANGE', stage:null, authority:null};
  }
  const f = fields(prBody);
  if (f.mode === 'development') {
    must(changed.every(developmentPath), 'DEVELOPMENT_PROTECTED_OR_OUT_OF_SCOPE_PATH');
    return {status:'SOURCE_DEVELOPMENT_ONLY', stage:null, authority:'NONE'};
  }
  return {status:'CURRENT_MILESTONE_SCOPED', stage:f.stage, authority:null};
}

export function assessRoutineSourcePolicy({
  contract, changed, prNumber, prBody, headSha, baseHasContract = true,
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
    const approval = requiredApprovalLeaf({contract, changed, prNumber, prBody, headSha});
    if (approval !== null) {
      return Object.freeze({admit:false, reason:`APPROVAL_REQUIRED:${approval}`});
    }
    const gate = checkPrLeaf({
      contract, changed, prNumber, prBody, headSha, baseHasContract,
    });
    if (gate.status !== 'SOURCE_DEVELOPMENT_ONLY' || gate.authority !== 'NONE') {
      return Object.freeze({admit:false, reason:gate.status || 'NOT_SOURCE_DEVELOPMENT'});
    }
    return Object.freeze({admit:true, reason:'ROUTINE_SOURCE', admission:'routine-source', gate});
  } catch (error) {
    return Object.freeze({admit:false, reason:error?.message || 'ASSESSMENT_FAILED'});
  }
}