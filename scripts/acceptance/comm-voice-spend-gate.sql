\set ON_ERROR_STOP on
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
\ir ../../supabase/migrations/20261206140000_comm_voice_spend_gate.sql
DO $$ BEGIN
 IF has_schema_privilege('anon','asi_comm_finance','USAGE') OR has_schema_privilege('authenticated','asi_comm_finance','USAGE')
 OR has_table_privilege('service_role','asi_comm_finance.gate','UPDATE')
 OR has_table_privilege('service_role','asi_comm_finance.attempt','INSERT')
 OR has_function_privilege('service_role','asi_comm_finance.reconcile_verified(uuid,text,bigint,text)','EXECUTE')
 THEN RAISE EXCEPTION 'privilege leak'; END IF;
END $$;
INSERT INTO asi_comm_finance.session_binding(id,purpose,account_id,property_id,booking_id,active,emergency_approved) VALUES
 ('00000000-0000-4000-8000-000000000001','guest','10000000-0000-4000-8000-000000000001','p','b',true,true),
 ('00000000-0000-4000-8000-000000000002','guest','10000000-0000-4000-8000-000000000001','p','b',true,false);
INSERT INTO asi_comm_finance.session_binding(id,purpose,visitor_id,active) VALUES
 ('00000000-0000-4000-8000-000000000003','public_onboarding','20000000-0000-4000-8000-000000000001',true);
INSERT INTO asi_comm_finance.rate VALUES
 ('tts-fixture','fixture','tts','tts','RUB',0,10,0,100,0,now()+interval '1 hour',true),
 ('llm-fixture','fixture','llm','llm','RUB',0,10,20,100,100,now()+interval '1 hour',true),
 ('expired','fixture','tts','tts','RUB',0,10,0,100,0,now()-interval '1 hour',true),
 ('foreign-currency','fixture','tts','tts','USD',0,10,0,100,0,now()+interval '1 hour',true);
INSERT INTO asi_comm_finance.cap VALUES
 ('global','*',1000),('daily','*',1000),('monthly','*',1000),('public_daily','*',100),('emergency_daily','*',100),
 ('session','00000000-0000-4000-8000-000000000001',1000),('session','00000000-0000-4000-8000-000000000002',1000),
 ('session','00000000-0000-4000-8000-000000000003',1000),
 ('visitor','20000000-0000-4000-8000-000000000001',100),
 ('account','10000000-0000-4000-8000-000000000001',1000),
 ('property',jsonb_build_array('10000000-0000-4000-8000-000000000001','p')::text,1000),
 ('booking',jsonb_build_array('10000000-0000-4000-8000-000000000001','p','b')::text,100),
 ('emergency_booking',jsonb_build_array('10000000-0000-4000-8000-000000000001','p','b')::text,50);
-- A fully provisioned request must be denied by the default HOLD, not by missing fixtures.
SET ROLE service_role;
DO $$ DECLARE a jsonb; BEGIN
 a:=asi_comm_finance.authorize_once(gen_random_uuid(),'00000000-0000-4000-8000-000000000001','tts-fixture',repeat('a',64),'emergency_reserve',4,0);
 IF a->>'allowed' IS DISTINCT FROM 'false' OR a->>'reason' IS DISTINCT FROM 'hold_or_disabled' THEN RAISE EXCEPTION 'default HOLD not enforced %',a; END IF;
END $$;
RESET ROLE;
UPDATE asi_comm_finance.gate SET enabled=true,hold=false;
SET ROLE service_role;
DO $$
DECLARE s uuid:='00000000-0000-4000-8000-000000000001'; s2 uuid:='00000000-0000-4000-8000-000000000002'; pub uuid:='00000000-0000-4000-8000-000000000003';
 id uuid:='30000000-0000-4000-8000-000000000001'; a jsonb;
BEGIN
 IF (asi_comm_finance.authorize_once(gen_random_uuid(),s,'expired',repeat('a',64),'regular',1,0)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),s,'foreign-currency',repeat('a',64),'regular',1,0)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),s,'tts-fixture',repeat('a',64),'regular',101,0)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),s,'tts-fixture',repeat('a',64),'regular',1,-1)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),s,'llm-fixture',repeat('a',64),'regular',1,0)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),s,'tts-fixture',repeat('a',64),'public_onboarding',1,0)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),s2,'tts-fixture',repeat('a',64),'emergency_reserve',1,0)->>'allowed')::boolean OR
 (asi_comm_finance.authorize_once(gen_random_uuid(),pub,'tts-fixture',repeat('a',64),'emergency_reserve',1,0)->>'allowed')::boolean
 THEN RAISE EXCEPTION 'invalid request admitted'; END IF;
 a:=asi_comm_finance.authorize_once(id,s,'tts-fixture',repeat('a',64),'emergency_reserve',4,0);
 IF NOT (a->>'allowed')::boolean OR (a->>'maximum_micros')::bigint<>40 THEN RAISE EXCEPTION 'cost error %',a; END IF;
 IF (asi_comm_finance.authorize_once(id,s,'tts-fixture',repeat('a',64),'emergency_reserve',4,0)->>'allowed')::boolean THEN RAISE EXCEPTION 'replay allowed'; END IF;
 IF (asi_comm_finance.authorize_once(gen_random_uuid(),s,'tts-fixture',repeat('a',64),'emergency_reserve',2,0)->>'allowed')::boolean THEN RAISE EXCEPTION 'emergency cap bypass'; END IF;
 IF (asi_comm_finance.authorize_once(gen_random_uuid(),s2,'tts-fixture',repeat('a',64),'regular',7,0)->>'allowed')::boolean THEN RAISE EXCEPTION 'cross-session booking cap bypass'; END IF;
 IF NOT (asi_comm_finance.authorize_once(gen_random_uuid(),pub,'tts-fixture',repeat('a',64),'public_onboarding',10,0)->>'allowed')::boolean THEN RAISE EXCEPTION 'public denied'; END IF;
 IF (asi_comm_finance.authorize_once(gen_random_uuid(),pub,'tts-fixture',repeat('a',64),'public_onboarding',1,0)->>'allowed')::boolean THEN RAISE EXCEPTION 'public cap bypass'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT count(*) FROM asi_comm_finance.attempt)<>2 OR (SELECT count(*) FROM asi_comm_finance.allocation)<>15 THEN RAISE EXCEPTION 'partial or missing charge'; END IF;
 IF NOT asi_comm_finance.reconcile_verified('30000000-0000-4000-8000-000000000001','receipt-1',20,'RUB')
 OR NOT asi_comm_finance.reconcile_verified('30000000-0000-4000-8000-000000000001','receipt-1',20,'RUB')
 OR asi_comm_finance.reconcile_verified('30000000-0000-4000-8000-000000000001','receipt-1',0,'RUB')
 THEN RAISE EXCEPTION 'settlement not immutable/idempotent'; END IF;
END $$;
-- Concurrency harness follows, using two actual separate transactions.
SELECT 'FINANCE_BASE_FIXTURE_PASS';
