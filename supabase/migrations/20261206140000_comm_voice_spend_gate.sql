BEGIN;
-- Private financial boundary. Not an exposed Data API schema. No live rates,
-- caps, bindings or enablement seeded. PostgreSQL transactions serialize
-- all authorizations, independent of model/voice policy decisions.
CREATE SCHEMA asi_comm_finance;
REVOKE ALL ON SCHEMA asi_comm_finance FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE asi_comm_finance.gate (
 id boolean PRIMARY KEY DEFAULT true CHECK(id),
 enabled boolean NOT NULL DEFAULT false,
 hold boolean NOT NULL DEFAULT true,
 admission_serial bigint NOT NULL DEFAULT 0 CHECK(admission_serial>=0),
 currency text NOT NULL DEFAULT 'RUB' CHECK(currency = 'RUB')
);
INSERT INTO asi_comm_finance.gate DEFAULT VALUES;
CREATE TABLE asi_comm_finance.session_binding (
 id uuid PRIMARY KEY,
 purpose text NOT NULL CHECK(purpose IN ('guest','public_onboarding')),
 account_id uuid, property_id text, booking_id text, visitor_id uuid,
 active boolean NOT NULL DEFAULT false,
 emergency_approved boolean NOT NULL DEFAULT false,
 CHECK((purpose='guest' AND account_id IS NOT NULL AND property_id IS NOT NULL
  AND booking_id IS NOT NULL AND visitor_id IS NULL) OR
  (purpose='public_onboarding' AND visitor_id IS NOT NULL AND account_id IS NULL
  AND property_id IS NULL AND booking_id IS NULL AND NOT emergency_approved)),
 CHECK(property_id IS NULL OR length(property_id) BETWEEN 1 AND 160),
 CHECK(booking_id IS NULL OR length(booking_id) BETWEEN 1 AND 160)
);
CREATE TABLE asi_comm_finance.rate (
 id text PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 160),
 provider text NOT NULL CHECK(length(provider) BETWEEN 1 AND 80),
 model text NOT NULL CHECK(length(model) BETWEEN 1 AND 160),
 operation text NOT NULL CHECK(operation IN ('stt','llm','tts')),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 base_micros bigint NOT NULL CHECK(base_micros BETWEEN 0 AND 9007199254740991),
 input_micros bigint NOT NULL CHECK(input_micros BETWEEN 0 AND 9007199254740991),
 output_micros bigint NOT NULL CHECK(output_micros BETWEEN 0 AND 9007199254740991),
 max_input_units bigint NOT NULL CHECK(max_input_units BETWEEN 1 AND 1000000000),
 max_output_units bigint NOT NULL CHECK(max_output_units BETWEEN 0 AND 1000000000),
 valid_until timestamptz NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 CHECK(base_micros>0 OR input_micros>0 OR output_micros>0)
);
CREATE TABLE asi_comm_finance.cap (
 kind text NOT NULL CHECK(kind IN ('global','daily','monthly','public_daily','session','visitor','account','property','booking','emergency_booking','emergency_daily')),
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 400),
 ceiling bigint NOT NULL CHECK(ceiling BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(kind,subject)
);
CREATE TABLE asi_comm_finance.attempt (
 request_id uuid PRIMARY KEY,
 session_id uuid NOT NULL REFERENCES asi_comm_finance.session_binding(id),
 rate_id text NOT NULL REFERENCES asi_comm_finance.rate(id),
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 purpose text NOT NULL CHECK(purpose IN ('regular','service_reserve','emergency_reserve','public_onboarding')),
 provider text NOT NULL, model text NOT NULL, operation text NOT NULL,
 currency text NOT NULL, input_units bigint NOT NULL, output_units bigint NOT NULL,
 maximum_micros bigint NOT NULL CHECK(maximum_micros>0),
 charged_micros bigint NOT NULL CHECK(charged_micros>=0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 receipt_ref text UNIQUE,
 settled_at timestamptz,
 CHECK((receipt_ref IS NULL)=(settled_at IS NULL))
);
CREATE TABLE asi_comm_finance.allocation (
 request_id uuid NOT NULL REFERENCES asi_comm_finance.attempt(request_id),
 kind text NOT NULL, subject text NOT NULL, period text NOT NULL,
 PRIMARY KEY(request_id,kind),
 FOREIGN KEY(kind,subject) REFERENCES asi_comm_finance.cap(kind,subject)
);
CREATE INDEX comm_finance_allocation_scope ON asi_comm_finance.allocation(kind,subject,period);
-- No direct table permissions even for service_role. Private definer functions
-- narrowly grant the backend admission capability. No browser/model access.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['gate','session_binding','rate','cap','attempt','allocation'] LOOP
  EXECUTE format('ALTER TABLE asi_comm_finance.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON asi_comm_finance.%I FROM PUBLIC,anon,authenticated,service_role',t);
 END LOOP;
END $$;

-- Admin policy changes serialize against admissions, including rate/cap edits.
-- Database owners are trusted administrators; application callers cannot edit policy.
CREATE FUNCTION asi_comm_finance.lock_policy() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 UPDATE asi_comm_finance.gate SET admission_serial=admission_serial+1 WHERE id;
 RETURN NULL;
END $$;
CREATE TRIGGER comm_finance_binding_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
 ON asi_comm_finance.session_binding FOR EACH STATEMENT EXECUTE FUNCTION asi_comm_finance.lock_policy();
CREATE TRIGGER comm_finance_rate_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
 ON asi_comm_finance.rate FOR EACH STATEMENT EXECUTE FUNCTION asi_comm_finance.lock_policy();
CREATE TRIGGER comm_finance_cap_lock BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
 ON asi_comm_finance.cap FOR EACH STATEMENT EXECUTE FUNCTION asi_comm_finance.lock_policy();

-- Commit = one-shot admission, charged pessimistically at maximum. No replay,
-- including on a lost response. No retry/fallback without its own fresh grant.
-- Trusted server must bind the exact normalized provider payload hash, enforce
-- input/output bounds, and dispatch only once after successful commit.
CREATE FUNCTION asi_comm_finance.authorize_once(
 p_request uuid,p_session uuid,p_rate text,p_hash text,p_purpose text,
 p_input bigint,p_output bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g asi_comm_finance.gate%ROWTYPE; b asi_comm_finance.session_binding%ROWTYPE;
 r asi_comm_finance.rate%ROWTYPE; max_cost numeric; item record; ceiling bigint;
 used numeric; keys jsonb; day_key text; month_key text; moment timestamptz;
BEGIN
 UPDATE asi_comm_finance.gate SET admission_serial=admission_serial+1 WHERE id RETURNING * INTO g;
 IF NOT FOUND OR g.hold OR NOT g.enabled THEN RETURN jsonb_build_object('allowed',false,'reason','hold_or_disabled'); END IF;
 IF p_request IS NULL OR p_session IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
 OR p_purpose IS NULL OR p_purpose NOT IN ('regular','service_reserve','emergency_reserve','public_onboarding')
 OR p_input IS NULL OR p_output IS NULL OR p_input<1 OR p_output<0
 THEN RETURN jsonb_build_object('allowed',false,'reason','invalid_request'); END IF;
 IF EXISTS(SELECT 1 FROM asi_comm_finance.attempt WHERE request_id=p_request)
 THEN RETURN jsonb_build_object('allowed',false,'reason','already_authorized_no_replay'); END IF;
 SELECT * INTO b FROM asi_comm_finance.session_binding WHERE id=p_session AND active;
 IF NOT FOUND OR (b.purpose='public_onboarding') IS DISTINCT FROM (p_purpose='public_onboarding')
 OR (p_purpose='emergency_reserve' AND NOT b.emergency_approved)
 THEN RETURN jsonb_build_object('allowed',false,'reason','scope_or_purpose_denied'); END IF;
 moment:=clock_timestamp();
 SELECT * INTO r FROM asi_comm_finance.rate WHERE id=p_rate AND enabled AND currency=g.currency AND valid_until>moment;
 IF NOT FOUND OR p_input>r.max_input_units OR p_output>r.max_output_units
 OR (r.operation='llm' AND p_output=0)
 THEN RETURN jsonb_build_object('allowed',false,'reason','rate_or_units_denied'); END IF;
 max_cost:=r.base_micros::numeric+r.input_micros::numeric*p_input+r.output_micros::numeric*p_output;
 IF max_cost<1 OR max_cost>9007199254740991 THEN RETURN jsonb_build_object('allowed',false,'reason','cost_invalid'); END IF;
 day_key:=to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD');
 month_key:=to_char(moment AT TIME ZONE 'UTC','YYYY-MM');
 keys:=jsonb_build_array(
  jsonb_build_object('kind','global','subject','*','period','all'),
  jsonb_build_object('kind','daily','subject','*','period',day_key),
  jsonb_build_object('kind','monthly','subject','*','period',month_key),
  jsonb_build_object('kind','session','subject',b.id::text,'period','all'));
 IF b.purpose='public_onboarding' THEN
  keys:=keys||jsonb_build_array(
   jsonb_build_object('kind','public_daily','subject','*','period',day_key),
   jsonb_build_object('kind','visitor','subject',b.visitor_id::text,'period',day_key));
 ELSE
  keys:=keys||jsonb_build_array(
   jsonb_build_object('kind','account','subject',b.account_id::text,'period','all'),
   jsonb_build_object('kind','property','subject',jsonb_build_array(b.account_id::text,b.property_id)::text,'period','all'),
   jsonb_build_object('kind','booking','subject',jsonb_build_array(b.account_id::text,b.property_id,b.booking_id)::text,'period','all'));
  IF p_purpose='emergency_reserve' THEN
   keys:=keys||jsonb_build_array(
    jsonb_build_object('kind','emergency_booking','subject',jsonb_build_array(b.account_id::text,b.property_id,b.booking_id)::text,'period','all'),
    jsonb_build_object('kind','emergency_daily','subject','*','period',day_key));
  END IF;
 END IF;
 FOR item IN SELECT * FROM jsonb_to_recordset(keys) AS k(kind text,subject text,period text) LOOP
  SELECT c.ceiling INTO ceiling FROM asi_comm_finance.cap c WHERE c.kind=item.kind AND c.subject=item.subject;
  IF NOT FOUND THEN RETURN jsonb_build_object('allowed',false,'reason','missing_cap','scope',item.kind); END IF;
  SELECT coalesce(sum(a.charged_micros),0) INTO used FROM asi_comm_finance.allocation x
   JOIN asi_comm_finance.attempt a USING(request_id)
   WHERE x.kind=item.kind AND x.subject=item.subject AND x.period=item.period;
  IF used+max_cost>ceiling THEN RETURN jsonb_build_object('allowed',false,'reason','cap_exhausted','scope',item.kind); END IF;
 END LOOP;
 INSERT INTO asi_comm_finance.attempt(request_id,session_id,rate_id,request_hash,purpose,provider,model,operation,currency,input_units,output_units,maximum_micros,charged_micros)
 VALUES(p_request,p_session,p_rate,p_hash,p_purpose,r.provider,r.model,r.operation,g.currency,p_input,p_output,max_cost::bigint,max_cost::bigint);
 INSERT INTO asi_comm_finance.allocation(request_id,kind,subject,period)
 SELECT p_request,k.kind,k.subject,k.period FROM jsonb_to_recordset(keys) AS k(kind text,subject text,period text);
 RETURN jsonb_build_object('allowed',true,'request_id',p_request,'maximum_micros',max_cost,
  'currency',g.currency,'provider',r.provider,'model',r.model,'operation',r.operation,'request_hash',p_hash);
END $$;

-- Reconciliation is an administrator-only action. A verified unique provider
-- receipt must be checked outside this function. Uncertain/billed-but-lost
-- attempts remain charged at their maximum, even after restart/day rollover.
-- An unexpectedly higher actual charge is recorded and closes the gate.
CREATE FUNCTION asi_comm_finance.reconcile_verified(
 p_request uuid,p_receipt text,p_actual bigint,p_currency text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a asi_comm_finance.attempt%ROWTYPE; g asi_comm_finance.gate%ROWTYPE;
BEGIN
 UPDATE asi_comm_finance.gate SET admission_serial=admission_serial+1 WHERE id RETURNING * INTO g;
 IF NOT FOUND OR p_receipt IS NULL OR length(p_receipt) NOT BETWEEN 1 AND 240 OR
 p_actual IS NULL OR p_actual NOT BETWEEN 0 AND 9007199254740991 OR p_currency IS NULL THEN RETURN false; END IF;
 SELECT * INTO a FROM asi_comm_finance.attempt WHERE request_id=p_request FOR UPDATE;
 IF NOT FOUND OR a.currency<>p_currency THEN RETURN false; END IF;
 IF a.settled_at IS NOT NULL THEN RETURN a.receipt_ref=p_receipt AND a.charged_micros=p_actual; END IF;
 IF EXISTS(SELECT 1 FROM asi_comm_finance.attempt WHERE receipt_ref=p_receipt) THEN RETURN false; END IF;
 UPDATE asi_comm_finance.attempt SET charged_micros=p_actual,receipt_ref=p_receipt,settled_at=clock_timestamp()
 WHERE request_id=p_request;
 IF p_actual>a.maximum_micros THEN UPDATE asi_comm_finance.gate SET hold=true,enabled=false WHERE id; END IF;
 RETURN true;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA asi_comm_finance FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA asi_comm_finance TO service_role;
GRANT EXECUTE ON FUNCTION asi_comm_finance.authorize_once(uuid,uuid,text,text,text,bigint,bigint) TO service_role;
COMMIT;
