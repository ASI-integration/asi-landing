\set ON_ERROR_STOP on
-- Run only against empty disposable PostgreSQL 17.11, with the four migration
-- files expanded by the harness. No real data, credentials or provider calls.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE TABLE public.accounts(id uuid PRIMARY KEY);
CREATE TABLE public.properties(id uuid PRIMARY KEY,account_id uuid REFERENCES public.accounts(id));
GRANT SELECT,UPDATE ON public.accounts TO service_role;
GRANT SELECT ON public.properties TO service_role;
\ir ../../supabase/migrations/20260918120000_ru_commercial_pilot_lifecycle_v1.sql
\ir ../../supabase/migrations/20261206100000_ru_commercial_pilot_report_snapshot.sql
\ir ../../supabase/migrations/20261206110000_ru_asi_unified_subscription.sql
\ir ../../supabase/migrations/20261206130000_ru_launch_order_preparation.sql
INSERT INTO public.accounts VALUES ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
INSERT INTO public.properties VALUES
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002');
SET ROLE service_role;
INSERT INTO public.ru_commercial_pilot_lifecycle(account_id,property_id,status,setup_started_at,ready_at,pilot_started_at,pilot_ends_at,pilot_completed_at,report_ready_at,report_json)
SELECT account_id,id::text,'report_ready',now()-interval '16 days',now()-interval '15 days',now()-interval '15 days',now()-interval '1 day',now()-interval '1 day',now(),
 jsonb_build_object('version',1,'accountId',account_id::text,'propertyId',id::text,'coverage','canonical_records_created_during_pilot')
FROM public.properties WHERE id::text IN ('20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000004');
INSERT INTO public.ru_rental_connection_drafts(account_id,slot,draft) VALUES
 ('10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','{"step":3,"name":"A"}'),
 ('10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002','{"step":3,"name":"B"}'),
 ('10000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000001','{"step":3,"name":"Foreign"}');
DO $$
DECLARE a uuid:='10000000-0000-4000-8000-000000000001'; foreign_account uuid:='10000000-0000-4000-8000-000000000002';
 p text:='20000000-0000-4000-8000-000000000001'; q text:='20000000-0000-4000-8000-000000000002'; r text:='20000000-0000-4000-8000-000000000003';
 foreign_p text:='20000000-0000-4000-8000-000000000004';
 payment1 text:='50000000-0000-4000-8000-000000000001'; payment2 text:='50000000-0000-4000-8000-000000000002';
 o uuid; renewal uuid; paid_end timestamptz; renewal_end timestamptz;
BEGIN
 IF public.ru_asi_prepare_unified_order(a,ARRAY[p,r],123456,30) IS NOT NULL THEN RAISE EXCEPTION 'missing report accepted'; END IF;
 IF public.ru_asi_prepare_unified_order(a,ARRAY[p,foreign_p],123456,30) IS NOT NULL THEN RAISE EXCEPTION 'foreign scope accepted'; END IF;
 IF public.ru_asi_prepare_unified_order(a,ARRAY[p,p],123456,30) IS NOT NULL THEN RAISE EXCEPTION 'duplicate properties accepted'; END IF;
 o:=public.ru_asi_prepare_unified_order(a,ARRAY[p,q],123456,30);
 IF o IS NULL THEN RAISE EXCEPTION 'order rejected'; END IF;
 IF public.ru_asi_prepare_unified_order(a,ARRAY[q,p],123456,30) IS DISTINCT FROM o THEN RAISE EXCEPTION 'order not idempotent'; END IF;
 IF public.ru_asi_prepare_unified_order(a,ARRAY[p,q],1,30) IS NOT NULL THEN RAISE EXCEPTION 'pending price changed'; END IF;
 IF public.ru_asi_has_active_subscription(a,p) OR public.ru_asi_settle_unified_subscription(o,payment1,123456,'RUB','paid') THEN RAISE EXCEPTION 'unbound entitlement'; END IF;
 IF public.ru_asi_bind_unified_order_payment(foreign_account,o,payment1,123456,'RUB') THEN RAISE EXCEPTION 'foreign binding'; END IF;
 IF public.ru_asi_bind_unified_order_payment(a,o,payment1,1,'RUB') THEN RAISE EXCEPTION 'wrong amount bound'; END IF;
 IF NOT public.ru_asi_bind_unified_order_payment(a,o,payment1,123456,'RUB') THEN RAISE EXCEPTION 'bind failed'; END IF;
 IF public.ru_asi_bind_unified_order_payment(a,o,payment2,123456,'RUB') THEN RAISE EXCEPTION 'rebind accepted'; END IF;
 IF NOT public.ru_asi_settle_unified_subscription(o,payment1,123456,'RUB','paid') THEN RAISE EXCEPTION 'settle failed'; END IF;
 IF NOT public.ru_asi_has_active_subscription(a,p) OR NOT public.ru_asi_has_active_subscription(a,q) OR public.ru_asi_has_active_subscription(a,r) THEN RAISE EXCEPTION 'scope entitlement incorrect'; END IF;
 SELECT ends_at INTO paid_end FROM public.ru_asi_subscription_orders WHERE id=o;
 IF public.ru_asi_prepare_unified_order(a,ARRAY[p],123456,30) IS NOT NULL THEN RAISE EXCEPTION 'active portfolio changed'; END IF;
 renewal:=public.ru_asi_prepare_unified_order(a,ARRAY[p,q],234567,45);
 IF renewal IS NULL OR renewal=o THEN RAISE EXCEPTION 'renewal rejected'; END IF;
 IF NOT public.ru_asi_bind_unified_order_payment(a,renewal,payment2,234567,'RUB') THEN RAISE EXCEPTION 'renewal bind failed'; END IF;
 IF NOT public.ru_asi_settle_unified_subscription(renewal,payment2,234567,'RUB','paid') THEN RAISE EXCEPTION 'renewal settle failed'; END IF;
 SELECT ends_at INTO renewal_end FROM public.ru_asi_subscription_orders WHERE id=renewal;
 IF (SELECT starts_at FROM public.ru_asi_subscription_orders WHERE id=renewal) IS DISTINCT FROM paid_end OR renewal_end<>paid_end+interval '1080 hours' THEN RAISE EXCEPTION 'renewal lost paid time'; END IF;
 IF NOT public.ru_asi_settle_unified_subscription(renewal,payment2,234567,'RUB','paid') OR (SELECT ends_at FROM public.ru_asi_subscription_orders WHERE id=renewal)<>renewal_end THEN RAISE EXCEPTION 'replay extended period'; END IF;
 IF public.ru_asi_has_active_subscription(foreign_account,p) THEN RAISE EXCEPTION 'foreign entitlement'; END IF;
 IF (SELECT count(*) FROM public.ru_rental_connection_drafts WHERE account_id=a)<>2 THEN RAISE EXCEPTION 'slot isolation failed'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF has_table_privilege('authenticated','public.ru_rental_connection_drafts','SELECT') OR has_function_privilege('authenticated','public.ru_asi_prepare_unified_order(uuid,text[],bigint,integer)','EXECUTE') OR has_function_privilege('anon','public.ru_asi_bind_unified_order_payment(uuid,uuid,text,bigint,text)','EXECUTE') THEN RAISE EXCEPTION 'privilege leak'; END IF;
END $$;
SELECT 'LAUNCH_SQL_PASS' AS result;
