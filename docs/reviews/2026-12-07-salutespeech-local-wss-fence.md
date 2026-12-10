# Local physical WSS fence proof, 2026-12-07

Scope: real TLS socket to localhost, disposable copied StopCock and SQLite ledgers. Reuse existing _claim_transport_once and _send_tls_chunk; one durable claim, same reservation for HTTP Upgrade and one masked text frame, no external traffic or provider credentials. Fixture directory on one.com: /home/administrator/asi-salute-wss-local-e471qrr9 (fixture.py and RESULT.json). Original two harness executions failed on operation ID prefix and bytearray header parsing respectively; corrected fixture only, no financial gate modification. Final run 7/7 PASS.

| Scenario | Upgrade received | Text frame received | Completed |
|---|---:|---:|---|
| normal | 1 | 1 | yes |
| HOLD after durable claim before Upgrade | 0 | 0 | no |
| HOLD after Upgrade before text | 1 | 0 | no |
| invalid Upgrade acceptance | 1 | 0 | no |
| lost response after text | 1 | 1 | no |
| duplicate claim | 0 | 0 | no |
| zero cap | 0 | 0 | no |

Unknown effects retain the reservation. Fixture uses synthetic terminal response, no real audio delta or WSS provider traffic, no actual PostgreSQL in this run, no production auth, strict production deadline/peer correlation, control-frame handling, cancellation and credential lifecycle still require review. The previous application handoff has 145/145 tests; this separate physical proof is not a full end-to-end live dialogue. Existing protected production executor not modified, no paid calls, no deployment, no change to global cap or policy. User instruction: finish communication module before demo. STT model ID and published cost verified: openai/whisper-large-v3, 0.0061 RUB/sec. Official public API specification inspected does not document a transcription endpoint; do not activate an assumed OpenAI-compatible STT route. Require exact provider contract before admission. Next: integrate validated loopback write mechanism with trusted WSS transport and bounded complete PCM collector, then actual PG/WSS combined test, STT provider contract, user binding/time/session and language, Telegram/web integration and existing baseline fixes; public demo last.
