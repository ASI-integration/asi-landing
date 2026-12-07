# Communication finance PostgreSQL adapter

Isolated development snapshot from 068040d; no live deployment.

The adapter receives a trusted dedicated least-privilege connection, explicitly begins a READ COMMITTED transaction, verifies current_user is service_role, binds the seven parameters to the existing authorize_once RPC, validates the returned grant, commits, then returns the grant. Invalid or ambiguous database results fail closed; an ambiguous COMMIT is not retried. Discard uncertain connections. The outer application admission boundary checks provider/model/operation bindings again and maps exceptions to unknown/no-replay.

Acceptance: 53/53 tests in four files; focused strict TypeScript PASS for adapter and its tests. The 11 new adapter tests use simulated PostgreSQL connection responses, not a live database. The earlier real disposable PostgreSQL integration was separate. Full-project typecheck in this isolated environment previously timed out after 90 seconds; no full-project pass asserted.

Not yet wired to a runtime pool, actual provider credentials, an authoritative Engine-wide dispatch fence or network transport. Two HOLD observations alone are not atomic. No production authorization, live payment, API call, Engine restart or changes to its cap. No automatic transfer to the administrator repository.
