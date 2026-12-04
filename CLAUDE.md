# Claude Code — ASI repository instructions

Read and follow the root [AGENTS.md](AGENTS.md) before making changes. It is the shared instruction source for Codex, Claude and other agents; do not duplicate or override its safety, testing-budget, protected-branch, or release-gate rules.

For ASI Global short-term rentals, Strigunov, the RU website or STR modules, also follow the **STR product canon** section in `AGENTS.md`. The approved requirements file lives outside the repo (`D:/ASI-Workspace/STR_PRODUCT_CANON.json`); `docs/STR_PRODUCT_CANON.md` is the implementation inventory. Canon is not release approval.

In particular, follow **MCP / Desktop Commander efficiency (persistent across tasks)** in AGENTS.md: batch same-target read-only diagnostics/build/test steps, avoid repetitive status polling, inspect only targeted file ranges, and preserve independent authorization and fail-closed checks.
