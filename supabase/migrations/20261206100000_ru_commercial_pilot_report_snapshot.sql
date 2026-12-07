-- Additive source-only migration; requires separate owner-approved DB rollout.
-- Persist report with its canonical lifecycle CAS. No billing side effects.
ALTER TABLE public.ru_commercial_pilot_lifecycle
  ADD COLUMN IF NOT EXISTS report_json JSONB;
ALTER TABLE public.ru_commercial_pilot_lifecycle
  ADD CONSTRAINT ru_commercial_pilot_report_snapshot_chk CHECK (
    status NOT IN ('report_ready','continued','stopped') OR
    COALESCE(
      report_json IS NOT NULL AND jsonb_typeof(report_json) = 'object'
      AND report_json->>'version' = '1'
      AND report_json->>'accountId' = account_id::text
      AND report_json->>'propertyId' = property_id
      AND report_ready_at IS NOT NULL AND report_ready_at >= pilot_completed_at,
      FALSE
    )
  ) NOT VALID;
ALTER TABLE public.ru_commercial_pilot_lifecycle
  ADD CONSTRAINT ru_commercial_pilot_continuation_timestamp_chk CHECK (
    status NOT IN ('continued','stopped') OR
    COALESCE(continuation_decided_at IS NOT NULL AND continuation_decided_at >= report_ready_at, FALSE)
  ) NOT VALID;
-- NOT VALID preserves older rows for explicit review; new/updated rows are checked.
