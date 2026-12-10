-- Preserve all existing connection IDs and foreign keys. A legacy other
-- connection is not guessed to be an OTA unless it already has a valid tag.
BEGIN;
ALTER TABLE public.booking_channel_manager_connections ADD COLUMN source_id text NOT NULL DEFAULT 'legacy';
UPDATE public.booking_channel_manager_connections SET source_id=metadata->>'cm02SourceId'
 WHERE provider='other' AND metadata->>'cm02SourceId' IN ('avito','sutochno','yandex_travel','ostrovok','ozon_travel');
ALTER TABLE public.booking_channel_manager_connections
 ADD CONSTRAINT booking_cm_source_identity_check CHECK (
  (source_id='legacy' AND (provider<>'other' OR coalesce(metadata->>'cm02SourceId','') NOT IN ('avito','sutochno','yandex_travel','ostrovok','ozon_travel')))
  OR (provider='other' AND source_id IN ('avito','sutochno','yandex_travel','ostrovok','ozon_travel')
      AND (metadata->>'cm02SourceId') IS NOT DISTINCT FROM source_id));
ALTER TABLE public.booking_channel_manager_connections
 ADD CONSTRAINT booking_cm_property_provider_source_unique UNIQUE(property_setup_id,provider,source_id);
ALTER TABLE public.booking_channel_manager_connections DROP CONSTRAINT booking_channel_manager_connections_property_provider_unique;
CREATE FUNCTION public.booking_cm_reject_source_retag() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NEW.source_id IS DISTINCT FROM OLD.source_id OR NEW.provider IS DISTINCT FROM OLD.provider
    OR (OLD.provider='other' AND (NEW.metadata->>'cm02SourceId') IS DISTINCT FROM (OLD.metadata->>'cm02SourceId'))
 THEN RAISE EXCEPTION 'channel_source_immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_reject_source_retag() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER booking_cm_source_immutable BEFORE UPDATE ON public.booking_channel_manager_connections
 FOR EACH ROW EXECUTE FUNCTION public.booking_cm_reject_source_retag();
-- Durable state for the technical handoff. This table is NOT live-write
-- permission; the actual publisher remains disabled until separate admission.
CREATE TABLE public.booking_cm_writer_handoff (
 property_setup_id uuid PRIMARY KEY REFERENCES public.booking_property_setup_profiles(id) ON DELETE CASCADE,
 account_id text NOT NULL,
 phase text NOT NULL CHECK (phase IN ('external_only','frozen','asi_only','rollback_frozen')),
 revision bigint NOT NULL CHECK (revision >= 0),
 accepted_digest text CHECK (accepted_digest IS NULL OR accepted_digest ~ '^[a-f0-9]{64}$'),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (phase='external_only' OR accepted_digest IS NOT NULL)
);
ALTER TABLE public.booking_cm_writer_handoff ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_cm_writer_handoff FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.booking_cm_writer_handoff TO service_role;
CREATE POLICY booking_cm_writer_service_only ON public.booking_cm_writer_handoff
 FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE FUNCTION public.booking_cm_writer_handoff_cas(
 p_setup uuid,p_account text,p_expected_revision bigint,p_phase text,p_digest text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE old_row public.booking_cm_writer_handoff%ROWTYPE; affected integer;
BEGIN
 -- Use the canonical property/account, not a connection's caller metadata.
 IF NOT EXISTS (SELECT 1 FROM public.booking_property_setup_profiles s
   JOIN public.properties p ON p.id::text=s.property_id::text
   WHERE s.id=p_setup AND p.account_id::text=p_account)
 THEN RETURN false; END IF;
 IF p_expected_revision=-1 THEN
   IF p_phase<>'external_only' OR p_digest IS NOT NULL THEN RETURN false; END IF;
   INSERT INTO public.booking_cm_writer_handoff(property_setup_id,account_id,phase,revision)
   VALUES(p_setup,p_account,'external_only',0) ON CONFLICT DO NOTHING;
   GET DIAGNOSTICS affected=ROW_COUNT;
   RETURN affected=1;
 END IF;
 SELECT * INTO old_row FROM public.booking_cm_writer_handoff
 WHERE property_setup_id=p_setup AND account_id=p_account FOR UPDATE;
 IF NOT FOUND OR old_row.revision<>p_expected_revision THEN RETURN false; END IF;
 IF NOT coalesce((
   (old_row.phase='external_only' AND p_phase='external_only' AND p_digest ~ '^[a-f0-9]{64}$')
   OR (old_row.phase='external_only' AND p_phase='frozen' AND old_row.accepted_digest IS NOT NULL AND p_digest=old_row.accepted_digest)
   OR (old_row.phase='frozen' AND p_phase='asi_only' AND p_digest=old_row.accepted_digest)
   OR (old_row.phase='asi_only' AND p_phase='rollback_frozen' AND p_digest=old_row.accepted_digest)
   OR (old_row.phase IN ('frozen','rollback_frozen') AND p_phase='external_only' AND p_digest IS NULL)
 ),false) THEN RETURN false; END IF;
 UPDATE public.booking_cm_writer_handoff SET phase=p_phase,revision=revision+1,accepted_digest=p_digest,updated_at=now()
 WHERE property_setup_id=p_setup AND account_id=p_account AND revision=p_expected_revision;
 GET DIAGNOSTICS affected=ROW_COUNT;
 RETURN affected=1;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_writer_handoff_cas(uuid,text,bigint,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_writer_handoff_cas(uuid,text,bigint,text,text) TO service_role;
COMMIT;
