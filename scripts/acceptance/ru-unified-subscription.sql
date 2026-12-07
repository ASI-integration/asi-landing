-- Run only against an empty disposable database with the isolated fixture schema.
\set ON_ERROR_STOP on
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE public.accounts(id uuid PRIMARY KEY);
CREATE TABLE public.properties(id uuid PRIMARY KEY,account_id uuid REFERENCES public.accounts(id));
GRANT SELECT ON public.properties TO service_role;
\ir ../../supabase/migrations/20261206110000_ru_asi_unified_subscription.sql
INSERT INTO public.accounts VALUES ('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
INSERT INTO public.properties VALUES
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002');
DO $$ BEGIN
 IF has_table_privilege('authenticated','public.ru_asi_subscription_orders','INSERT')
 OR has_function_privilege('anon','public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.ru_asi_has_active_subscription(uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'client privilege leak'; END IF;
END $$;
SET ROLE service_role;
INSERT INTO public.ru_asi_subscription_orders(id,account_id,property_ids,amount_minor,provider_payment_id,starts_at,ends_at)
VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',
 ARRAY['20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002'],12345,'synthetic-provider-1',now()-interval '1 hour',now()+interval '30 days'),
 ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001',
 ARRAY['20000000-0000-4000-8000-000000000003'],12345,'synthetic-provider-2',now()-interval '1 hour',now()+interval '30 days');
DO $$
DECLARE a uuid := '10000000-0000-4000-8000-000000000001'; p text := '20000000-0000-4000-8000-000000000001';
 o uuid := '30000000-0000-4000-8000-000000000001'; before_at timestamptz;
BEGIN
 IF public.ru_asi_has_active_subscription(a,p) THEN RAISE EXCEPTION 'pending access'; END IF;
 IF public.ru_asi_settle_unified_subscription(o,'wrong',12345,'RUB','paid') THEN RAISE EXCEPTION 'wrong provider'; END IF;
 IF public.ru_asi_settle_unified_subscription(o,'synthetic-provider-1',1,'RUB','paid') THEN RAISE EXCEPTION 'wrong amount'; END IF;
 IF public.ru_asi_settle_unified_subscription(o,'synthetic-provider-1',12345,'USD','paid') THEN RAISE EXCEPTION 'wrong currency'; END IF;
 IF public.ru_asi_settle_unified_subscription('30000000-0000-4000-8000-000000000002','synthetic-provider-2',12345,'RUB','paid') THEN RAISE EXCEPTION 'foreign property'; END IF;
 IF NOT public.ru_asi_settle_unified_subscription(o,'synthetic-provider-1',12345,'RUB','paid') THEN RAISE EXCEPTION 'paid rejected'; END IF;
 IF NOT public.ru_asi_has_active_subscription(a,p) OR NOT public.ru_asi_has_active_subscription(a,'20000000-0000-4000-8000-000000000002') THEN RAISE EXCEPTION 'covered object rejected'; END IF;
 IF public.ru_asi_has_active_subscription(a,'20000000-0000-4000-8000-000000000003') OR public.ru_asi_has_active_subscription('10000000-0000-4000-8000-000000000002',p) THEN RAISE EXCEPTION 'cross-account access'; END IF;
 SELECT verified_at INTO before_at FROM public.ru_asi_subscription_orders WHERE id=o;
 IF NOT public.ru_asi_settle_unified_subscription(o,'synthetic-provider-1',12345,'RUB','paid') THEN RAISE EXCEPTION 'replay rejected'; END IF;
 IF (SELECT verified_at FROM public.ru_asi_subscription_orders WHERE id=o) <> before_at THEN RAISE EXCEPTION 'replay changed verified time'; END IF;
 UPDATE public.ru_asi_subscription_orders SET starts_at=now()-interval '2 days',ends_at=now()-interval '1 day' WHERE id=o;
 IF public.ru_asi_has_active_subscription(a,p) THEN RAISE EXCEPTION 'expired access'; END IF;
 UPDATE public.ru_asi_subscription_orders SET starts_at=now()-interval '1 hour',ends_at=now()+interval '1 day',status='revoked' WHERE id=o;
 IF public.ru_asi_has_active_subscription(a,p) OR public.ru_asi_settle_unified_subscription(o,'synthetic-provider-1',12345,'RUB','paid') THEN RAISE EXCEPTION 'revocation bypass'; END IF;
END $$;
RESET ROLE;
SELECT 'UNIFIED_SQL_PASS' AS result;
