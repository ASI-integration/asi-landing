/**
 * Technical debt after P0-01 (canonical RU commercial pilot lifecycle):
 *
 * Supporting / non-canonical layers (do not delete; do not treat as commercial SSOT):
 * - CRM `crm_contacts.status` including `active_pilot` — operator capacity / rollout queue
 * - Ops v17 `ops_v17_onboardings.pilot_activated_at` — internal zero-touch wizard
 * - Guest Autopilot `accounts.lifecycle_*` + `TRIAL_DAYS` — international Stripe trial
 * - `pilot-readiness` — object passport evidence only (reused as start gate, not commercial clock)
 *
 * Report snapshot, report_ready and stopped are wired in the canonical lifecycle.
 * Continued probes the service-only unified order contract. Order issuance, pricing,
 * refunds, renewal and actual paid rollout remain gated. Never reuse the international trial.
 * Report metrics are canonical recorded rows, not proof of complete live telemetry.
 */
export const RU_COMMERCIAL_PILOT_LIFECYCLE_DEBT = [
  'crm_active_pilot_not_ssot',
  'ops_v17_pilot_active_not_ssot',
  'guestautopilot_trial_not_ru_pilot',
  'unified_order_issuance_pricing_refunds_renewal_pending',
  'pilot_report_live_scope_acceptance_pending',
] as const;
