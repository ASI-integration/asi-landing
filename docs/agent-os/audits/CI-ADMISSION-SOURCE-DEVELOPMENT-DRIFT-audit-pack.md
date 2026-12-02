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
| Fail-closed | API/compare/contract ambiguity, `compare.truncated`, incomplete rename inventory → no `routine-source` |
| Isolation | Only `PR Validation` + `routine-source` at `pollQueue`, `selectJob`, and `authorize` |
| Standing envelope | `ROUTINE_SOURCE_ADMISSION_ONLY` in `standing-request-guard.mjs` stays **disabled** for live effects; transport uses **leaf** `routine-source-admission-policy.mjs` (no Engine/standing imports) |
| Policy self-protection | CI admission modules listed in `GOVERNANCE` → `CONTRACT-CHANGE` attestation |

## 3. Mechanism (post-patch)

1. `scripts/ci/routine-source-admission-policy.mjs` — leaf classifier (predicates mirrored from governance; no `check-demo-release` / standing / host-authority imports).
2. `scripts/ci/source-development-admission.mjs` — compare inventory (`filename` + `previous_filename`, reject `truncated`) + GitHub read helper.
3. `pollQueue` — after failed owner comment, if workflow is `PR Validation`, call `assessRoutineSourceFromGithub`.
4. `selectJob` / `authorize` — `routine-source` only for PR Validation.
5. `install-ephemeral-dispatcher.sh` copies dispatcher + both admission modules to `usr/local/lib/asi/`.

**Invariants preserved:** fork deny, ledger `0/0`, route label binding, no registration-token from dispatcher, `EXECUTE` env gate unchanged.

## 4. Negative scenarios (offline)

Run from repo root:

```bash
node --test scripts/ci/source-development-admission.test.mjs
node --test scripts/ci/ephemeral-dispatcher.test.mjs
# optional isolated install proof (bash, no production host):
SRC=scripts/ci bash scripts/ci/prove-installed-dispatcher.sh
```

| Scenario | Expected |
|----------|----------|
| Development UX paths + `Release-Mode: development` | `admit: true`, `routine-source` |
| `scripts/ci/*` governance patch | `APPROVAL_REQUIRED:CONTRACT-CHANGE` |
| `scripts/ci/ephemeral-dispatcher.mjs` only | `CONTRACT-CHANGE` (not `RELEASE-EXCEPTION`) |
| `compare.truncated === true` | `COMPARE_INVALID` |
| `previous_filename` on governed path | deny (full inventory) |
| In-stage `implementation` + ordinary `src/` | not `SOURCE_DEVELOPMENT_ONLY` |
| `src/app/api/...` under development mode | blocked |
| `package.json` / `.github/workflows/*` / `execution-adapters/*.mjs` | blocked |
| Owner comment path | still `owner-comment` |
| `selectJob` / `authorize` + `routine-source` on non–PR Validation | idle / `UNAUTHORIZED_JOB` |
| Install `PATHS` include admission leaf modules | present in staged tree |

## 5. Positive scenario (offline)

690-like fixture in `source-development-admission.test.mjs` and `ephemeral-dispatcher.test.mjs` (`routine-source admits PR Validation without owner comment`).

## 6. Bootstrap: admitting the CI-policy PR itself (no circular dependency)

This policy PR touches `scripts/ci/*` and `docs/agent-os/RELEASE-GOVERNANCE.md` → **not** `developmentPath` → **not** `routine-source`.

**Adoption path under current policy (before live activation):**

1. Draft PR with `Release-Mode: implementation` / governance metadata as required.
2. Owner exact-head comment: `ASI-OWNER-APPROVE:CONTRACT-CHANGE:<pr>:<headSha>` (existing transport).
3. Merge only after green `validate` + independent review (unchanged RED merge gate).
4. Physical `install-ephemeral-dispatcher.sh` on one.com is a **separate** owner step; installer now stages all three `.mjs` modules.

PR #690 remains on `routine-source` **only after** policy merge + dispatcher install; until then owner-comment `RELEASE-EXCEPTION` is **not** recommended for routine UX.

## 7. Files in the policy diff (audit checklist)

- `scripts/ci/routine-source-admission-policy.mjs` (new leaf)
- `scripts/ci/source-development-admission.mjs` (new)
- `scripts/ci/source-development-admission.test.mjs` (new)
- `scripts/ci/ephemeral-dispatcher.mjs` (transport admission)
- `scripts/ci/ephemeral-dispatcher.test.mjs` (regressions)
- `scripts/ci/install-ephemeral-dispatcher.sh` (package paths)
- `scripts/ci/prove-installed-dispatcher.sh` (install proof)
- `scripts/agent-os/check-demo-release.mjs` (`GOVERNANCE` paths only)
- `docs/agent-os/RELEASE-GOVERNANCE.md` (doc sync)
- `docs/agent-os/audits/CI-ADMISSION-SOURCE-DEVELOPMENT-DRIFT-audit-pack.md` (this file)

**Explicitly out of scope:** standing activation, ledger, Gold image, `ASI_DISPATCHER_EXECUTE` change, PR #690 branch, merge, live install.

## 8. Grok audit prompts

1. Confirm leaf policy cannot return `admit: true` when `requiredApprovalLeaf !== null`.
2. Confirm `authorize` / `selectJob` reject `routine-source` outside PR Validation and without exact route label.
3. Confirm diff does not widen `ADMISSION_KINDS`, paid ledger, or deploy workflows.
4. Confirm install package is self-contained (three `.mjs` modules).
5. Confirm compare inventory matches governance rename discipline.
6. Confirm CI admission paths are in `GOVERNANCE`.

**Cost of audit / tests:** 0 ₽ (local `node --test` only).