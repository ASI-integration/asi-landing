# CM-03 technical handoff and source identity

Source identity migration retains existing provider enums and child foreign keys.
An explicitly tagged legacy OTA is backfilled; untagged other remains legacy.
A connection cannot change its provider or OTA source tag after creation.
The new unique key is property_setup_id + provider + source_id.
Use metadata.cm02SourceId at creation (ops-admin path), not to retag an existing
connection. Reuse an ID only for the same source. External IDs remain per
connection; normalized CM-02 IDs are source-qualified. Existing unqualified
legacy imports require review before using the normalized export on that
connection; never infer equivalence by raw ID.

The existing Live Core import path still handles storage, canonical reservation
availability checks and local booking intake. Provider exports process only the
booking records actually observed in that export, never interpret absence as a
cancellation. A possible-duplicate reference is a candidate, not an accepted
binding; repeated reconciliation does not silently promote it.

The read-only compareMultichannel function accepts explicitly scoped validated
CM-02 observations and expected per-channel rates for an explicit day horizon.
It conservatively blocks on missing observations, rate drift, availability
drift or possible overlapping/duplicate bookings; it never opens inventory or
publishes a rate. Cross-source duplicate resolution needs verified mapping.
Price differences may be intentional per channel. This is a comparator, not a
polling job, publisher, or proof of the completeness of vendor feeds.

The offline handoff model transitionWriter has one simulated authority:
external_only -> frozen -> asi_only -> rollback_frozen -> external_only.
Requires clean scoped comparison, explicit owner approval, proof of external
write disable and drained queue, unchanged comparison digest, separate live
admission; rollback first disables and drains ASI. Revisions reject stale
transitions. No actual provider writes or credentials are enabled. Server-only handoff-store persists the transition via an atomic PostgreSQL CAS
on canonical property/account and revision. The DB checks phase order and
accepted digest. It does not grant live write permission. Before live use,
bind actual provider-side fence receipts and fresh verified observations, and
wire the writer guard into the actual publication transport. This is not a
successful live cutover. The older offline circuit now
requires a successful current booking comparison before its simulated
disable step; that older simulation does not substitute for the full protocol.

Tested original access/import migration + new migration on disposable local
PostgreSQL 17.11, with three independent OTA connections on one property,
child references, independent status/price, rejection of duplicate and retag,
and restricted roles. This is a migration slice, not a full production schema.
No Supabase CLI was installed; plain SQL migration and psql were used locally.
