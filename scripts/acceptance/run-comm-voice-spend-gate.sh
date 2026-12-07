#!/usr/bin/env bash
# Disposable local PostgreSQL 17.11, with network disabled; no credentials or real data.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d /tmp/asi-comm-finance.XXXXXX)
ct=asi-comm-finance-test-$(date +%s)-$$
trap 'podman rm -f "$ct" >/dev/null 2>&1 || :' EXIT
podman run -d --name "$ct" --network none --pull=never -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.11 >/dev/null
for i in $(seq 1 50); do if podman exec "$ct" pg_isready -U postgres >/dev/null 2>&1; then break; fi; sleep .2; done
{ sed '/^\\ir /,$d' scripts/acceptance/comm-voice-spend-gate.sql; cat supabase/migrations/20261206140000_comm_voice_spend_gate.sql; sed '1,/^\\ir /d' scripts/acceptance/comm-voice-spend-gate.sql; } | podman exec -i "$ct" psql -U postgres -X -v ON_ERROR_STOP=1 > "$tmp/base.log" 2>&1 || { tail -60 "$tmp/base.log";echo EVIDENCE="$tmp";exit 1; }
grep FINANCE_BASE_FIXTURE_PASS "$tmp/base.log"
# 20 micros are already charged; independently authorized sessions share an 100-micro
# booking cap. Two calls of 50 micros must never both be admitted.
pids=()
for suffix in 11 12; do
 session_end=$((suffix-10))
 (podman exec "$ct" psql -U postgres -X -At -v ON_ERROR_STOP=1 -c "SET ROLE service_role; SELECT asi_comm_finance.authorize_once('30000000-0000-4000-8000-0000000000$suffix','00000000-0000-4000-8000-00000000000$session_end','tts-fixture',repeat('b',64),'regular',5,0)->>'allowed';" > "$tmp/race-$suffix.log") &
 pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
test "$(grep -hxc true "$tmp"/race-*.log | awk '{s+=$1}END{print s}')" = 1
test "$(grep -hxc false "$tmp"/race-*.log | awk '{s+=$1}END{print s}')" = 1
echo CONCURRENT_BOOKING_CAP_PASS
# Old MVCC snapshots cannot admit two calls using stale cap consumption.
# The shared row version changes on every authorization and reconciliation.
podman exec "$ct" psql -U postgres -X -v ON_ERROR_STOP=1 -c "UPDATE asi_comm_finance.cap SET ceiling=130 WHERE kind='booking';" >/dev/null
pids=()
for suffix in 21 22; do
 session_end=$((suffix-20))
 (set +e; podman exec "$ct" psql -U postgres -X -At -v ON_ERROR_STOP=1 -c "SET ROLE service_role; BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT pg_sleep(0.5); SELECT asi_comm_finance.authorize_once('30000000-0000-4000-8000-0000000000$suffix','00000000-0000-4000-8000-00000000000$session_end','tts-fixture',repeat('c',64),'regular',4,0)->>'allowed'; COMMIT;" > "$tmp/mvcc-$suffix.log" 2>&1; echo "$?" > "$tmp/mvcc-$suffix.rc") &
 pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
# Exactly one committed authorization; a stale snapshot may be denied or raise
# serialization_failure. Neither outcome grants permission to call a provider.
test "$(podman exec "$ct" psql -U postgres -X -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM asi_comm_finance.attempt WHERE request_hash=repeat('c',64);")" = 1
echo REPEATABLE_READ_CAP_PASS
podman exec -i "$ct" psql -U postgres -X -v ON_ERROR_STOP=1 <<'SQL' > "$tmp/final.log" 2>&1 || { cat "$tmp/final.log";echo EVIDENCE="$tmp";exit 1; }
DO $$ DECLARE attempt_id uuid; BEGIN
 SELECT a.request_id INTO attempt_id FROM asi_comm_finance.attempt a WHERE a.purpose='regular' AND a.maximum_micros=50;
 IF NOT asi_comm_finance.reconcile_verified(attempt_id,'receipt-overrun',51,'RUB') THEN RAISE EXCEPTION 'overrun not reconciled'; END IF;
 IF NOT (SELECT g.hold AND NOT g.enabled FROM asi_comm_finance.gate g WHERE g.id) THEN RAISE EXCEPTION 'overrun did not close gate'; END IF;
 IF asi_comm_finance.reconcile_verified(attempt_id,'receipt-1',20,'RUB') THEN RAISE EXCEPTION 'receipt substitution accepted'; END IF;
END $$;
SET ROLE service_role;
DO $$ BEGIN
 IF (asi_comm_finance.authorize_once(gen_random_uuid(),'00000000-0000-4000-8000-000000000001','tts-fixture',repeat('b',64),'emergency_reserve',1,0)->>'allowed')::boolean THEN RAISE EXCEPTION 'HOLD bypass'; END IF;
END $$;
RESET ROLE;
SELECT 'OVERRUN_AND_HOLD_PASS';
SQL
grep OVERRUN_AND_HOLD_PASS "$tmp/final.log"
echo EVIDENCE="$tmp"
