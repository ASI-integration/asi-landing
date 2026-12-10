\set ON_ERROR_STOP on
-- Run only against an empty disposable PostgreSQL instance.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE TABLE public.booking_owner_setup_profiles(id uuid PRIMARY KEY);
CREATE TABLE public.booking_property_setup_profiles(id uuid PRIMARY KEY,owner_setup_id uuid REFERENCES public.booking_owner_setup_profiles(id),property_id text);
CREATE TABLE public.booking_ops_records(id uuid PRIMARY KEY);
CREATE TABLE public.properties(id text PRIMARY KEY,account_id text NOT NULL);
GRANT SELECT ON public.properties,public.booking_property_setup_profiles TO service_role;
\ir ../../supabase/migrations/20260701111403_channel_manager_access_import_v1.sql
INSERT INTO public.booking_owner_setup_profiles VALUES ('10000000-0000-4000-8000-000000000001');
INSERT INTO public.booking_property_setup_profiles VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','fixture-flat');
INSERT INTO public.properties VALUES ('fixture-flat','fixture-account');
INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,metadata,provider_account_ref)
 VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','other','{"cm02SourceId":"avito"}','avito-owner');
INSERT INTO public.booking_channel_imported_objects(connection_id,provider,external_object_id) VALUES ('30000000-0000-4000-8000-000000000001','other','same');
INSERT INTO public.booking_channel_imported_bookings(connection_id,provider,external_booking_id,external_object_id,status) VALUES ('30000000-0000-4000-8000-000000000001','other','same-booking','same','confirmed');
INSERT INTO public.booking_channel_calendar_snapshots(connection_id,provider,external_object_id,date,price_amount,currency,availability_status) VALUES ('30000000-0000-4000-8000-000000000001','other','same','2026-12-10',5000,'RUB','booked');
\ir ../../supabase/migrations/20261206120000_channel_manager_source_identity.sql
SET ROLE service_role;
INSERT INTO public.booking_channel_manager_connections(id,owner_setup_id,property_setup_id,provider,source_id,metadata,provider_account_ref)
 VALUES
 ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','other','sutochno','{"cm02SourceId":"sutochno"}','sutochno-owner'),
 ('30000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','other','yandex_travel','{"cm02SourceId":"yandex_travel"}','yandex-owner');
INSERT INTO public.booking_channel_imported_objects(connection_id,provider,external_object_id)
 SELECT id,provider,'same' FROM public.booking_channel_manager_connections WHERE source_id IN ('sutochno','yandex_travel');
INSERT INTO public.booking_channel_imported_bookings(connection_id,provider,external_booking_id,external_object_id,status)
 SELECT id,provider,'same-booking','same','confirmed' FROM public.booking_channel_manager_connections WHERE source_id IN ('sutochno','yandex_travel');
INSERT INTO public.booking_channel_calendar_snapshots(connection_id,provider,external_object_id,date,price_amount,currency,availability_status)
 SELECT id,provider,'same','2026-12-10',6000,'RUB','blocked' FROM public.booking_channel_manager_connections WHERE source_id IN ('sutochno','yandex_travel');
UPDATE public.booking_channel_manager_connections SET access_status='received' WHERE source_id='sutochno';
DO $$
BEGIN
 IF (SELECT count(*) FROM public.booking_channel_manager_connections)<>3 THEN RAISE EXCEPTION 'missing connections'; END IF;
 IF (SELECT source_id FROM public.booking_channel_manager_connections WHERE id='30000000-0000-4000-8000-000000000001') IS DISTINCT FROM 'avito' THEN RAISE EXCEPTION 'backfill failed'; END IF;
 IF (SELECT count(*) FROM public.booking_channel_imported_objects)<>3 OR (SELECT count(*) FROM public.booking_channel_imported_bookings)<>3 OR (SELECT count(*) FROM public.booking_channel_calendar_snapshots)<>3 THEN RAISE EXCEPTION 'lost children'; END IF;
 IF (SELECT count(*) FROM public.booking_channel_manager_connections WHERE access_status='received')<>1 THEN RAISE EXCEPTION 'status mixed'; END IF;
 IF (SELECT price_amount FROM public.booking_channel_calendar_snapshots WHERE connection_id='30000000-0000-4000-8000-000000000001') IS DISTINCT FROM 5000 THEN RAISE EXCEPTION 'rate mixed'; END IF;
 BEGIN
 INSERT INTO public.booking_channel_manager_connections(property_setup_id,provider,source_id,metadata)
 VALUES ('20000000-0000-4000-8000-000000000001','other','avito','{"cm02SourceId":"avito"}');
 RAISE EXCEPTION 'duplicate source accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
 UPDATE public.booking_channel_manager_connections SET source_id='ostrovok',metadata='{"cm02SourceId":"ostrovok"}' WHERE source_id='avito';
 RAISE EXCEPTION 'retag accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN
 UPDATE public.booking_channel_manager_connections SET metadata='{"cm02SourceId":"ostrovok"}' WHERE source_id='avito';
 RAISE EXCEPTION 'metadata retag accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
DO $$
DECLARE p uuid:='20000000-0000-4000-8000-000000000001'; a text:='fixture-account'; d text:=repeat('a',64);
BEGIN
 IF public.booking_cm_writer_handoff_cas(p,'foreign',-1,'external_only',NULL) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'foreign scope admitted'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,-1,'external_only',NULL) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'init rejected'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,-1,'external_only',NULL) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'second init'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,0,'asi_only',d) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'skip freeze'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,0,'external_only',d) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'accept rejected'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,0,'frozen',d) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'stale revision accepted'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,1,'frozen',d) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'freeze rejected'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,2,'asi_only',repeat('b',64)) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'changed digest admitted'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,2,'asi_only',d) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'asi transition rejected'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,3,'external_only',NULL) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'rollback bypass'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,3,'rollback_frozen',d) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'rollback freeze rejected'; END IF;
 IF public.booking_cm_writer_handoff_cas(p,a,4,'external_only',NULL) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'rollback rejected'; END IF;
 IF (SELECT revision FROM public.booking_cm_writer_handoff WHERE property_setup_id=p) IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'revision incorrect'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF has_table_privilege('authenticated','public.booking_channel_manager_connections','INSERT') OR has_table_privilege('anon','public.booking_channel_manager_connections','SELECT') OR has_function_privilege('authenticated','public.booking_cm_writer_handoff_cas(uuid,text,bigint,text,text)','EXECUTE') OR has_table_privilege('anon','public.booking_cm_writer_handoff','UPDATE') THEN RAISE EXCEPTION 'privilege leak'; END IF;
END $$;
SELECT 'CM03_SQL_PASS' AS result;
