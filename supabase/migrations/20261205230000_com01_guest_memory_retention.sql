-- COM-01: 24 calendar months, UTC, physical retention of guest memory only.
-- Apply through the normal approved database release. No contacts or bookings deleted.
CREATE SCHEMA IF NOT EXISTS asi_guest_maintenance;
REVOKE ALL ON SCHEMA asi_guest_maintenance FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA asi_guest_maintenance TO service_role;

CREATE OR REPLACE FUNCTION asi_guest_maintenance.expire_guest_memory()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  cutoff timestamptz := ((statement_timestamp() AT TIME ZONE 'UTC') - interval '24 months') AT TIME ZONE 'UTC';
  bindings bigint; preferences bigint; events bigint; profiles bigint; corporate bigint; stays bigint;
BEGIN
  DELETE FROM public.guest_memory_channel_bindings WHERE verified_at < cutoff;
  GET DIAGNOSTICS bindings = ROW_COUNT;
  DELETE FROM public.guest_memory_preferences WHERE updated_at < cutoff;
  GET DIAGNOSTICS preferences = ROW_COUNT;
  DELETE FROM public.guest_memory_events WHERE occurred_at < cutoff;
  GET DIAGNOSTICS events = ROW_COUNT;
  -- Corporate evidence is written as an ISO timestamp. Invalid legacy text
  -- is not retained as a verified affiliation (PostgreSQL 17 target).
  UPDATE public.guest_memory_profiles SET corporate_profile = NULL
  WHERE account_id IS NOT NULL AND corporate_profile IS NOT NULL AND
    CASE WHEN pg_input_is_valid(corporate_profile->>'verifiedAt', 'timestamp with time zone')
      THEN (corporate_profile->>'verifiedAt')::timestamptz < cutoff ELSE true END;
  GET DIAGNOSTICS corporate = ROW_COUNT;
  UPDATE public.guest_memory_profiles SET last_stay_at = NULL, stay_count = 0
  WHERE account_id IS NOT NULL AND last_stay_at < cutoff;
  GET DIAGNOSTICS stays = ROW_COUNT;
  DELETE FROM public.guest_memory_profiles WHERE last_seen_at < cutoff;
  GET DIAGNOSTICS profiles = ROW_COUNT;
  RETURN jsonb_build_object('bindings', bindings, 'preferences', preferences,
    'events', events, 'profiles', profiles, 'corporate', corporate, 'stays', stays);
END;
$$;
REVOKE ALL ON FUNCTION asi_guest_maintenance.expire_guest_memory() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION asi_guest_maintenance.expire_guest_memory() TO service_role;

-- Plain PostgreSQL installations can invoke the function from their existing
-- database maintenance scheduler. Supabase with pg_cron already installed
-- automatically registers one named nightly job, idempotently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('asi-guest-memory-expire-24m', '17 3 * * *',
      'SELECT asi_guest_maintenance.expire_guest_memory()');
  END IF;
END;
$$;
