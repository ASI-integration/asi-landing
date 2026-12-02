# CI-ADMISSION-SOURCE-DEVELOPMENT-DRIFT — independent audit pack (Grok)

**Defect ID:** `CI-ADMISSION-SOURCE-DEVELOPMENT-DRIFT`
**Purpose:** Align ephemeral transport admission with existing governance `SOURCE_DEVELOPMENT_ONLY`
**Scope of this pack:** source-only policy PR; **no** merge, install, activation, production, ledger, FIX6B, or PR #690 HEAD changes.

## 1. Problem statement

| Layer | Fact |
|-------|------|
| Governance (`requiredApproval` + `checkPr`) | `Release-Mode: development` + `developmentPath` → `requiredApproval: null`, `SOURCE_DEVELOPMENT_ONLY`, `authority: NONE` |
| Transport (`ephemeral-dispatcher.mjs`) | `pull_request` without `ASI-OWNER-APPROVE:*` → run omitted from queue |
| Host | `ASI_DISPATCHER_EXECUTE=NO` → `BOOT_HELD` even when queued (unchanged) |

Routine UX PRs (e.g. #690) queue on GitHub but never receive ephemeral route labels.

## 2. Architecture vs `AUTONOMY_POLICY.md` and `standing-request-guard`

| Requirement | This change |
|-------------|-------------|
| No merge/deploy/finance/policy expansion | Transport only; `authorize` still read-only; no new `ADMISSION_KINDS` |
| Fail-closed | API/compare/contract ambiguity → no `routine-source` |
| Isolation | Only `PR Validation` + `routine-source`; other workflows unchanged |
| Standing envelope | `ROUTINE_SOURCE_ADMISSION_ONLY` in `standing-request-guard.mjs` stays **disabled** for live effects; `routine-source` is **not** signed standing authority |
| YELLOW standing rule (AUTONOMY §29) | Mirrors governance in read-only module; does not replace owner gates for protected work |

## 3. Mechanism (post-patch)

1. `scripts/ci/source-development-admission.mjs` — pure functions calling exported `requiredApproval` + `checkPr` (same rules as CI).
2. `pollQueue` — after failed owner comment, if workflow is `PR Validation`, call `assessRoutineSourceFromGithub`.
3. `selectJob` / `authorize` — accept `admission: routine-source` only for PR Validation.

**Invariants preserved:** fork deny, ledger `0/0`, route label binding, no registration-token from dispatcher, `EXECUTE` env gate unchanged.

## 4. Negative scenarios (offline)

Run from repo root:

```bash
node --test scripts/ci/source-development-admission.test.mjs
node --test scripts/ci/ephemeral-dispatcher.test.mjs
```

| Scenario | Expected |
|----------|----------|
| Development UX paths + `Release-Mode: development` | `admit: true`, `routine-source` |
| `scripts/ci/*` governance patch | `APPROVAL_REQUIRED:CONTRACT-CHANGE` |
| `src/app/api/...` under development mode | blocked (`DEVELOPMENT_PROTECTED_OR_OUT_OF_SCOPE_PATH` / not admitted) |
| Owner comment path | still `owner-comment` |
| `authorize` + `routine-source` on non–PR Validation | `UNAUTHORIZED_JOB` |

## 5. Positive scenario (offline)

690-like fixture in `source-development-admission.test.mjs` and `ephemeral-dispatcher.test.mjs` (`routine-source admits PR Validation without owner comment`).

## 6. Bootstrap: admitting the CI-policy PR itself (no circular dependency)

This policy PR touches `scripts/ci/*` and `docs/agent-os/RELEASE-GOVERNANCE.md` → **not** `developmentPath` → **not** `routine-source`.

**Adoption path under current policy (before install):**

1. Open draft PR from `feat/ci-admission-routine-source` (or successor) with `Release-Mode: implementation` / governance metadata as required.
2. Owner exact-head comment: `ASI-OWNER-APPROVE:CONTRACT-CHANGE:<pr>:<headSha>` (existing transport).
3. Merge only after green `validate` + independent review (unchanged RED merge gate).
4. Physical `install-ephemeral-dispatcher.sh` on one.com is a **separate** owner step; not part of this pack.

PR #690 remains on `routine-source` **only after** policy merge + dispatcher install; until then owner-comment `RELEASE-EXCEPTION` is **not** recommended for routine UX.

## 7. Files in the policy diff (audit checklist)

- `scripts/ci/source-development-admission.mjs` (new)
- `scripts/ci/source-development-admission.test.mjs` (new)
- `scripts/ci/ephemeral-dispatcher.mjs` (transport admission)
- `scripts/ci/ephemeral-dispatcher.test.mjs` (regressions)
- `docs/agent-os/RELEASE-GOVERNANCE.md` (doc sync)
- `docs/agent-os/audits/CI-ADMISSION-SOURCE-DEVELOPMENT-DRIFT-audit-pack.md` (this file)

**Explicitly out of scope:** `.github/workflows/*` behavior, `check-demo-release.mjs` logic, standing activation, ledger, Gold image, `ASI_DISPATCHER_EXECUTE`, PR #690 branch.

## 8. Grok audit prompts

1. Confirm `assessSourceDevelopmentAdmission` cannot return `admit: true` when `requiredApproval !== null`.
2. Confirm `authorize` rejects `routine-source` without exact route label and workflow file.
3. Confirm diff does not widen `ADMISSION_KINDS`, paid ledger, or deploy workflows.
4. Confirm documentation matches code paths for development vs governance PRs.

**Cost of audit / tests:** 0 ₽ (local `node --test` only).