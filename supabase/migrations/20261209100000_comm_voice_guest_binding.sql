-- Guest proof enforcement; legacy unbound sessions retain text service, not paid voice.
BEGIN;
ALTER TABLE asi_comm_finance.session_binding
 ADD COLUMN guest_id text,
 ADD COLUMN guest_channel text,
 ADD COLUMN guest_external_ref_hash text,
 ADD COLUMN guest_proof_at timestamptz,
 ADD COLUMN guest_scope_expires_at timestamptz,
 ADD CONSTRAINT comm_finance_guest_binding_shape CHECK (
 (guest_id IS NULL AND guest_channel IS NULL AND guest_external_ref_hash IS NULL
  AND guest_proof_at IS NULL AND guest_scope_expires_at IS NULL)
 OR (purpose='guest' AND guest_id IS NOT NULL AND char_length(guest_id) BETWEEN 1 AND 120
  AND guest_channel IS NOT NULL AND guest_channel='telegram'
  AND guest_external_ref_hash IS NOT NULL AND guest_external_ref_hash ~ '^[0-9a-f]{64}$'
  AND guest_proof_at IS NOT NULL AND isfinite(guest_proof_at)
  AND guest_scope_expires_at IS NOT NULL AND isfinite(guest_scope_expires_at)
  AND guest_scope_expires_at>guest_proof_at));
-- Do not reassign an already provisioned finance session. Revocation is final.
CREATE FUNCTION asi_comm_finance.guard_guest_binding_immutable() RETURNS trigger
 LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF OLD.guest_id IS NOT NULL AND (
 ROW(OLD.id,OLD.purpose,OLD.account_id,OLD.property_id,OLD.booking_id,OLD.visitor_id,
 OLD.guest_id,OLD.guest_channel,OLD.guest_external_ref_hash,OLD.guest_proof_at,OLD.guest_scope_expires_at)
 IS DISTINCT FROM
 ROW(NEW.id,NEW.purpose,NEW.account_id,NEW.property_id,NEW.booking_id,NEW.visitor_id,
 NEW.guest_id,NEW.guest_channel,NEW.guest_external_ref_hash,NEW.guest_proof_at,NEW.guest_scope_expires_at)
 OR (NOT OLD.active AND NEW.active)) THEN RAISE EXCEPTION 'guest finance binding immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER comm_finance_guest_binding_immutable BEFORE UPDATE ON asi_comm_finance.session_binding
 FOR EACH ROW EXECUTE FUNCTION asi_comm_finance.guard_guest_binding_immutable();
REVOKE ALL ON FUNCTION asi_comm_finance.guard_guest_binding_immutable() FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;

-- Called under the existing finance gate lock. Lock exact proof/profile rows
-- through transaction commit, so concurrent revocation cannot slip past the claim.
-- Calendar horizon is evaluated in UTC, same as the existing 24-month memory.
CREATE FUNCTION asi_comm_finance.guest_scope_current(p_session uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE b asi_comm_finance.session_binding%ROWTYPE; t timestamptz; cutoff timestamptz;
BEGIN
 SELECT * INTO b FROM asi_comm_finance.session_binding WHERE id=p_session AND active FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF b.purpose='public_onboarding' THEN RETURN true; END IF;
 t:=clock_timestamp(); cutoff:=((t AT TIME ZONE 'UTC')-interval '24 months') AT TIME ZONE 'UTC';
 IF b.guest_id IS NULL OR b.guest_scope_expires_at<=t OR b.guest_proof_at>t OR b.guest_proof_at<cutoff THEN RETURN false; END IF;
 PERFORM 1 FROM public.guest_memory_channel_bindings c
 JOIN public.guest_memory_profiles p ON p.account_id=c.account_id AND p.guest_id=c.guest_id
 WHERE c.account_id=b.account_id AND c.guest_id=b.guest_id AND c.channel=b.guest_channel
 AND c.external_ref_hash=b.guest_external_ref_hash AND c.verified_at=b.guest_proof_at
 AND p.last_seen_at BETWEEN cutoff AND t FOR SHARE OF c,p;
 IF NOT FOUND THEN RETURN false; END IF;
 -- Exact current reservation, guest and tenant-owned property. Do not infer
 -- entitlement from a cached guest profile or a booking reference alone.
 PERFORM 1 FROM public.tg_guest_reservations r
 JOIN public.properties p ON p.id::text=r.property_id
 WHERE r.id=b.booking_id AND r.guest_id=b.guest_id
 AND r.property_id=b.property_id AND p.account_id=b.account_id
 AND p.status='active' AND r.status IN ('confirmed','checked_in')
 AND r.access_verified_at IS NOT NULL AND r.access_verified_at<=t
 AND r.check_out>t AND r.check_in IS NOT NULL AND r.check_out>r.check_in
 AND r.chat_id IS NOT NULL
 AND encode(sha256(convert_to(replace(jsonb_build_array(b.account_id::text,'telegram',r.chat_id::text)::text,', ',','),'UTF8')),'hex')=b.guest_external_ref_hash
 FOR SHARE OF r,p;
 IF NOT FOUND THEN RETURN false; END IF;
 t:=clock_timestamp(); cutoff:=((t AT TIME ZONE 'UTC')-interval '24 months') AT TIME ZONE 'UTC';
 IF b.guest_scope_expires_at<=t OR b.guest_proof_at>t OR b.guest_proof_at<cutoff THEN RETURN false; END IF;
 RETURN EXISTS(SELECT 1 FROM public.guest_memory_profiles p
  JOIN public.tg_guest_reservations r ON r.id=b.booking_id AND r.guest_id=b.guest_id AND r.property_id=b.property_id
  WHERE p.account_id=b.account_id AND p.guest_id=b.guest_id AND p.last_seen_at BETWEEN cutoff AND t AND r.check_out>t);
END $$;
REVOKE ALL ON FUNCTION asi_comm_finance.guest_scope_current(uuid) FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;

-- Private read-only API for the trusted server's verified inbound scope.
-- Never exposes identity values, never provisions a binding, never authorizes spend.
CREATE FUNCTION asi_comm_finance.verify_guest_binding(
 p_session uuid,p_account uuid,p_guest text,p_property text,p_booking text,p_channel text,p_ref_hash text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE g asi_comm_finance.gate%ROWTYPE;
BEGIN
 SELECT * INTO g FROM asi_comm_finance.gate WHERE id FOR SHARE;
 IF NOT FOUND OR g.hold OR NOT g.enabled THEN RETURN false; END IF;
 IF NOT EXISTS (SELECT 1 FROM asi_comm_finance.session_binding b
 WHERE b.id=p_session AND b.active AND b.purpose='guest' AND b.account_id=p_account
 AND b.guest_id=p_guest AND b.property_id=p_property AND b.booking_id=p_booking
 AND b.guest_channel=p_channel AND b.guest_external_ref_hash=p_ref_hash) THEN RETURN false; END IF;
 RETURN asi_comm_finance.guest_scope_current(p_session);
END $$;
REVOKE ALL ON FUNCTION asi_comm_finance.verify_guest_binding(uuid,uuid,text,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION asi_comm_finance.verify_guest_binding(uuid,uuid,text,text,text,text,text) TO service_role;

-- Preserve existing financial algorithms and privileges. Gate lock is acquired
-- in the original functions before calling guest_scope_current().


CREATE OR REPLACE FUNCTION asi_comm_finance.authorize_once(
 p_request uuid,p_session uuid,p_rate text,p_hash text,p_purpose text,
 p_input bigint,p_output bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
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
 IF r.operation IN ('stt','tts') AND NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN jsonb_build_object('allowed',false,'reason','guest_binding_denied'); END IF;
 moment:=clock_timestamp();
 IF r.valid_until<=moment THEN RETURN jsonb_build_object('allowed',false,'reason','rate_expired'); END IF;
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

CREATE OR REPLACE FUNCTION asi_comm_finance.claim_committed_dispatch(
 p_request uuid,p_hash text,p_provider text,p_model text,p_operation text,p_maximum bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE g asi_comm_finance.gate%ROWTYPE; a asi_comm_finance.attempt%ROWTYPE;
 b asi_comm_finance.session_binding%ROWTYPE; r asi_comm_finance.rate%ROWTYPE;
 item record; used numeric; keys jsonb; current_cost numeric; moment timestamptz;
BEGIN
 -- Same lock as authorize_once, binding/rate/cap changes and reconciliation.
 UPDATE asi_comm_finance.gate SET admission_serial=admission_serial+1 WHERE id RETURNING * INTO g;
 IF NOT FOUND OR g.hold OR NOT g.enabled THEN RETURN jsonb_build_object('allowed',false); END IF;
 IF p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR
 p_provider IS NULL OR p_model IS NULL OR p_operation IS NULL OR p_maximum IS NULL
 OR p_maximum<1 OR p_maximum>9007199254740991
 THEN RETURN jsonb_build_object('allowed',false); END IF;
 SELECT * INTO a FROM asi_comm_finance.attempt WHERE request_id=p_request FOR UPDATE;
 moment:=clock_timestamp();
 -- Short candidate lifetime; stale grants remain charged and must not be replayed.
 IF NOT FOUND OR a.dispatch_claimed_at IS NOT NULL OR a.settled_at IS NOT NULL
 OR a.created_at>moment OR a.created_at<moment-interval '60 seconds'
 OR a.request_hash<>p_hash OR a.provider<>p_provider OR a.model<>p_model
 OR a.operation<>p_operation OR a.maximum_micros<>p_maximum
 OR a.charged_micros<>a.maximum_micros OR a.currency<>g.currency
 THEN RETURN jsonb_build_object('allowed',false); END IF;
 SELECT * INTO b FROM asi_comm_finance.session_binding WHERE id=a.session_id AND active;
 IF NOT FOUND OR (b.purpose='public_onboarding') IS DISTINCT FROM (a.purpose='public_onboarding')
 OR (a.purpose='emergency_reserve' AND NOT b.emergency_approved)
 THEN RETURN jsonb_build_object('allowed',false); END IF;
 IF a.operation IN ('stt','tts') AND NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN jsonb_build_object('allowed',false); END IF;
 moment:=clock_timestamp();
 IF a.created_at>moment OR a.created_at<moment-interval '60 seconds' THEN RETURN jsonb_build_object('allowed',false); END IF;
 SELECT * INTO r FROM asi_comm_finance.rate WHERE id=a.rate_id AND enabled AND valid_until>moment;
 IF NOT FOUND OR r.currency<>a.currency OR r.provider<>a.provider OR r.model<>a.model OR r.operation<>a.operation
 OR a.input_units>r.max_input_units OR a.output_units>r.max_output_units
 THEN RETURN jsonb_build_object('allowed',false); END IF;
 current_cost:=r.base_micros::numeric+r.input_micros::numeric*a.input_units+r.output_micros::numeric*a.output_units;
 IF current_cost<>a.maximum_micros THEN RETURN jsonb_build_object('allowed',false); END IF;
 -- Reconstruct all required scopes from the current binding. Do not silently
 -- allow changed account/property/booking/visitor identity or period rollover.
 keys:=jsonb_build_array(
  jsonb_build_object('kind','global','subject','*','period','all'),
  jsonb_build_object('kind','daily','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')),
  jsonb_build_object('kind','monthly','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM')),
  jsonb_build_object('kind','session','subject',b.id::text,'period','all'));
 IF b.purpose='public_onboarding' THEN
  keys:=keys||jsonb_build_array(
   jsonb_build_object('kind','public_daily','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')),
   jsonb_build_object('kind','visitor','subject',b.visitor_id::text,'period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')));
 ELSE
  keys:=keys||jsonb_build_array(
   jsonb_build_object('kind','account','subject',b.account_id::text,'period','all'),
   jsonb_build_object('kind','property','subject',jsonb_build_array(b.account_id::text,b.property_id)::text,'period','all'),
   jsonb_build_object('kind','booking','subject',jsonb_build_array(b.account_id::text,b.property_id,b.booking_id)::text,'period','all'));
  IF a.purpose='emergency_reserve' THEN
   keys:=keys||jsonb_build_array(
    jsonb_build_object('kind','emergency_booking','subject',jsonb_build_array(b.account_id::text,b.property_id,b.booking_id)::text,'period','all'),
    jsonb_build_object('kind','emergency_daily','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')));
  END IF;
 END IF;
 IF (SELECT count(*) FROM asi_comm_finance.allocation WHERE request_id=p_request)<>jsonb_array_length(keys)
 THEN RETURN jsonb_build_object('allowed',false); END IF;
 FOR item IN SELECT k.kind,k.subject,k.period,c.ceiling FROM jsonb_to_recordset(keys) AS k(kind text,subject text,period text)
 LEFT JOIN asi_comm_finance.cap c ON c.kind=k.kind AND c.subject=k.subject LOOP
  IF item.ceiling IS NULL OR NOT EXISTS(SELECT 1 FROM asi_comm_finance.allocation x
   WHERE x.request_id=p_request AND x.kind=item.kind AND x.subject=item.subject AND x.period=item.period)
   THEN RETURN jsonb_build_object('allowed',false); END IF;
  SELECT coalesce(sum(t.charged_micros),0) INTO used FROM asi_comm_finance.allocation x
   JOIN asi_comm_finance.attempt t USING(request_id)
   WHERE x.kind=item.kind AND x.subject=item.subject AND x.period=item.period;
  IF used>item.ceiling THEN RETURN jsonb_build_object('allowed',false); END IF;
 END LOOP;
 UPDATE asi_comm_finance.attempt SET dispatch_claimed_at=moment WHERE request_id=p_request;
 RETURN jsonb_build_object('allowed',true,'request_id',a.request_id,'request_hash',a.request_hash,
  'provider',a.provider,'model',a.model,'operation',a.operation,'currency',a.currency,
  'maximum_micros',a.maximum_micros);
END $$;
-- Durable reservation and claim precede this second transaction. Recheck all
-- current grants, then keep gate and booking rows locked until the executor
-- finishes the single transport attempt.
ALTER TABLE asi_comm_finance.attempt
 ADD COLUMN transport_started_at timestamptz,
 ADD COLUMN transport_backend_pid integer,
 ADD COLUMN transport_backend_start timestamptz;
-- Commit the irreversible claim and start intent BEFORE any physical I/O.
-- A later rollback cannot erase it. No reconnect/resume: the subsequent
-- lease is bound to the exact PostgreSQL backend lifetime.
CREATE FUNCTION asi_comm_finance.prepare_product_voice_dispatch(
 p_request uuid,p_hash text,p_provider text,p_model text,p_operation text,p_maximum bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE receipt jsonb; backend_start_value timestamptz;
BEGIN
 IF p_operation NOT IN ('stt','tts') THEN RETURN false; END IF;
 SELECT backend_start INTO backend_start_value FROM pg_catalog.pg_stat_activity WHERE pid=pg_backend_pid();
 IF backend_start_value IS NULL THEN RETURN false; END IF;
 receipt:=asi_comm_finance.claim_committed_dispatch(p_request,p_hash,p_provider,p_model,p_operation,p_maximum);
 IF receipt->>'allowed' IS DISTINCT FROM 'true' THEN RETURN false; END IF;
 UPDATE asi_comm_finance.attempt SET transport_started_at=clock_timestamp(),
 transport_backend_pid=pg_backend_pid(),transport_backend_start=backend_start_value
 WHERE request_id=p_request AND transport_started_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'transport already started'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION asi_comm_finance.prepare_product_voice_dispatch(uuid,text,text,text,text,bigint)
 FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION asi_comm_finance.prepare_product_voice_dispatch(uuid,text,text,text,text,bigint)
 TO asi_comm_dispatch_executor;
CREATE FUNCTION asi_comm_finance.lock_claimed_voice_dispatch(
 p_request uuid,p_hash text,p_provider text,p_model text,p_operation text,p_maximum bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE g asi_comm_finance.gate%ROWTYPE; a asi_comm_finance.attempt%ROWTYPE;
 b asi_comm_finance.session_binding%ROWTYPE; r asi_comm_finance.rate%ROWTYPE;
 item record; used numeric; keys jsonb; current_cost numeric; moment timestamptz;
BEGIN
 -- Same lock as authorize_once, binding/rate/cap changes and reconciliation.
 UPDATE asi_comm_finance.gate SET admission_serial=admission_serial+1 WHERE id RETURNING * INTO g;
 IF NOT FOUND OR g.hold OR NOT g.enabled THEN RETURN false; END IF;
 IF p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR
 p_provider IS NULL OR p_model IS NULL OR p_operation IS NULL OR p_maximum IS NULL
 OR p_maximum<1 OR p_maximum>9007199254740991
 THEN RETURN false; END IF;
 SELECT * INTO a FROM asi_comm_finance.attempt WHERE request_id=p_request FOR UPDATE;
 moment:=clock_timestamp();
 -- Short candidate lifetime; stale grants remain charged and must not be replayed.
 IF NOT FOUND OR a.dispatch_claimed_at IS NULL OR a.transport_started_at IS NULL OR a.transport_backend_pid IS DISTINCT FROM pg_backend_pid()
 OR a.transport_backend_start IS DISTINCT FROM (SELECT backend_start FROM pg_catalog.pg_stat_activity WHERE pid=pg_backend_pid()) OR a.settled_at IS NOT NULL OR a.operation NOT IN ('stt','tts')
 OR a.created_at>moment OR a.created_at<moment-interval '60 seconds'
 OR a.request_hash<>p_hash OR a.provider<>p_provider OR a.model<>p_model
 OR a.operation<>p_operation OR a.maximum_micros<>p_maximum
 OR a.charged_micros<>a.maximum_micros OR a.currency<>g.currency
 THEN RETURN false; END IF;
 SELECT * INTO b FROM asi_comm_finance.session_binding WHERE id=a.session_id AND active;
 IF NOT FOUND OR (b.purpose='public_onboarding') IS DISTINCT FROM (a.purpose='public_onboarding')
 OR (a.purpose='emergency_reserve' AND NOT b.emergency_approved)
 THEN RETURN false; END IF;
 IF NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN false; END IF;
 moment:=clock_timestamp();
 IF a.created_at>moment OR a.created_at<moment-interval '60 seconds' THEN RETURN false; END IF;
 SELECT * INTO r FROM asi_comm_finance.rate WHERE id=a.rate_id AND enabled AND valid_until>moment;
 IF NOT FOUND OR r.currency<>a.currency OR r.provider<>a.provider OR r.model<>a.model OR r.operation<>a.operation
 OR a.input_units>r.max_input_units OR a.output_units>r.max_output_units
 THEN RETURN false; END IF;
 current_cost:=r.base_micros::numeric+r.input_micros::numeric*a.input_units+r.output_micros::numeric*a.output_units;
 IF current_cost<>a.maximum_micros THEN RETURN false; END IF;
 -- Reconstruct all required scopes from the current binding. Do not silently
 -- allow changed account/property/booking/visitor identity or period rollover.
 keys:=jsonb_build_array(
  jsonb_build_object('kind','global','subject','*','period','all'),
  jsonb_build_object('kind','daily','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')),
  jsonb_build_object('kind','monthly','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM')),
  jsonb_build_object('kind','session','subject',b.id::text,'period','all'));
 IF b.purpose='public_onboarding' THEN
  keys:=keys||jsonb_build_array(
   jsonb_build_object('kind','public_daily','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')),
   jsonb_build_object('kind','visitor','subject',b.visitor_id::text,'period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')));
 ELSE
  keys:=keys||jsonb_build_array(
   jsonb_build_object('kind','account','subject',b.account_id::text,'period','all'),
   jsonb_build_object('kind','property','subject',jsonb_build_array(b.account_id::text,b.property_id)::text,'period','all'),
   jsonb_build_object('kind','booking','subject',jsonb_build_array(b.account_id::text,b.property_id,b.booking_id)::text,'period','all'));
  IF a.purpose='emergency_reserve' THEN
   keys:=keys||jsonb_build_array(
    jsonb_build_object('kind','emergency_booking','subject',jsonb_build_array(b.account_id::text,b.property_id,b.booking_id)::text,'period','all'),
    jsonb_build_object('kind','emergency_daily','subject','*','period',to_char(moment AT TIME ZONE 'UTC','YYYY-MM-DD')));
  END IF;
 END IF;
 IF (SELECT count(*) FROM asi_comm_finance.allocation WHERE request_id=p_request)<>jsonb_array_length(keys)
 THEN RETURN false; END IF;
 FOR item IN SELECT k.kind,k.subject,k.period,c.ceiling FROM jsonb_to_recordset(keys) AS k(kind text,subject text,period text)
 LEFT JOIN asi_comm_finance.cap c ON c.kind=k.kind AND c.subject=k.subject LOOP
  IF item.ceiling IS NULL OR NOT EXISTS(SELECT 1 FROM asi_comm_finance.allocation x
   WHERE x.request_id=p_request AND x.kind=item.kind AND x.subject=item.subject AND x.period=item.period)
   THEN RETURN false; END IF;
  SELECT coalesce(sum(t.charged_micros),0) INTO used FROM asi_comm_finance.allocation x
   JOIN asi_comm_finance.attempt t USING(request_id)
   WHERE x.kind=item.kind AND x.subject=item.subject AND x.period=item.period;
  IF used>item.ceiling THEN RETURN false; END IF;
 END LOOP;
 -- Backend-local one-shot fence, independent of transaction rollback.
 -- Do not reacquire on this connection, even if the caller rolls back.
 IF EXISTS(SELECT 1 FROM pg_catalog.pg_locks WHERE locktype='advisory'
   AND pid=pg_backend_pid() AND granted) THEN RETURN false; END IF;
 IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended(p_request::text,0)) THEN RETURN false; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION asi_comm_finance.lock_claimed_voice_dispatch(uuid,text,text,text,text,bigint)
 FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION asi_comm_finance.lock_claimed_voice_dispatch(uuid,text,text,text,text,bigint)
 TO asi_comm_dispatch_executor;

-- Resolve only a previously provisioned, currently verified guest scope.
CREATE FUNCTION asi_comm_finance.resolve_guest_voice_session(
 p_account uuid,p_guest text,p_property text,p_booking text,p_ref_hash text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE g asi_comm_finance.gate%ROWTYPE; ids uuid[];
BEGIN
 SELECT * INTO g FROM asi_comm_finance.gate WHERE id FOR SHARE;
 IF NOT FOUND OR g.hold OR NOT g.enabled THEN RETURN NULL; END IF;
 SELECT array_agg(b.id) INTO ids FROM asi_comm_finance.session_binding b
 WHERE b.active AND b.purpose='guest' AND b.account_id=p_account
 AND b.guest_id=p_guest AND b.property_id=p_property AND b.booking_id=p_booking
 AND b.guest_channel='telegram' AND b.guest_external_ref_hash=p_ref_hash
 AND asi_comm_finance.guest_scope_current(b.id);
 IF coalesce(cardinality(ids),0)<>1 THEN RETURN NULL; END IF;
 RETURN ids[1];
END $$;
REVOKE ALL ON FUNCTION asi_comm_finance.resolve_guest_voice_session(uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION asi_comm_finance.resolve_guest_voice_session(uuid,text,text,text,text) TO service_role;
-- A chat is not a payment identity. Old pending sessions intentionally remain
-- unbound and require reconciliation rather than granting another checkout.
ALTER TABLE public.tg_conversation_sessions ADD COLUMN IF NOT EXISTS payment_attempt_id text;
-- BEGIN ATOMIC OTA CALENDAR RPC
-- The 52nd migration remains unapplied. This function is invoked as one
-- PostgREST transaction. An exception in either write statement rolls back
-- the entire replacement; no exception handler consumes a write failure.
CREATE FUNCTION public.booking_cm_replace_calendar_atomic_v1(
 p_connection_id uuid,p_expected_scope jsonb,p_run_id uuid,p_expected_fence jsonb,
 p_external_object_id text,p_date_from date,p_date_to date,p_rows jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE
 c public.booking_channel_manager_connections%ROWTYPE;
 lease_expiry timestamptz;
 account_text text;
 property_text text;
 expected_lock text;
 desired_count integer;
 affected integer;
BEGIN
 IF p_connection_id IS NULL OR p_run_id IS NULL OR
    jsonb_typeof(p_expected_scope) IS DISTINCT FROM 'object' OR
    jsonb_typeof(p_expected_fence) IS DISTINCT FROM 'object' OR
    p_expected_fence->>'kind' IS DISTINCT FROM 'incremental' OR
    NOT coalesce((p_expected_fence->>'scope') ~ '^[a-f0-9]{64}$',false) OR
    NOT coalesce((p_expected_fence->>'digest') ~ '^[a-f0-9]{64}$',false) OR
    NOT coalesce((p_expected_fence->>'revision') ~ '^[1-9][0-9]{0,15}$',false) OR
    p_date_from IS NULL OR p_date_to IS NULL OR NOT isfinite(p_date_from) OR NOT isfinite(p_date_to) OR
    p_date_from>p_date_to OR
    p_external_object_id IS NULL OR length(p_external_object_id) NOT BETWEEN 1 AND 512 OR
    jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR
    pg_column_size(p_rows)>1048576 THEN
  RAISE EXCEPTION 'offline_snapshot_calendar_invalid' USING ERRCODE='22023';
 END IF;
 desired_count:=jsonb_array_length(p_rows);
 IF desired_count>500 THEN RAISE EXCEPTION 'offline_snapshot_calendar_limit'; END IF;
 -- Serialize with the existing run/fence writers; hold the exact tenant and
 -- object records until the transaction ends.
 SELECT * INTO c FROM public.booking_channel_manager_connections WHERE id=p_connection_id FOR UPDATE;
 IF NOT FOUND OR c.provider<>'other' OR c.source_id NOT IN ('avito','sutochno') OR
    c.owner_setup_id IS NULL OR c.property_setup_id IS NULL OR
    c.id::text IS DISTINCT FROM p_expected_scope->>'connectionId' OR
    c.owner_setup_id::text IS DISTINCT FROM p_expected_scope->>'ownerSetupId' OR
    c.property_setup_id::text IS DISTINCT FROM p_expected_scope->>'propertySetupId' OR
    c.metadata->>'accountId' IS DISTINCT FROM p_expected_scope->>'accountId' OR
    c.metadata->>'cm02SourceId' IS DISTINCT FROM c.source_id OR
    p_external_object_id IS DISTINCT FROM c.source_id||':'||(c.metadata->>'cm02ExternalObjectId') OR
    c.metadata->'cm02OfflineWriteFence' IS DISTINCT FROM p_expected_fence OR
    c.metadata->'liveSyncLease'->>'runId' IS DISTINCT FROM p_run_id::text OR
    c.metadata->'liveSyncLease'->>'status' IS DISTINCT FROM 'held' THEN
  RAISE EXCEPTION 'offline_snapshot_calendar_scope_mismatch';
 END IF;
 SELECT p.account_id::text,p.id::text INTO account_text,property_text
 FROM public.booking_property_setup_profiles s JOIN public.properties p ON p.id::text=s.property_id
 WHERE s.id=c.property_setup_id AND s.owner_setup_id=c.owner_setup_id FOR SHARE OF s,p;
 IF NOT FOUND OR account_text IS NULL OR property_text IS NULL OR
    account_text IS DISTINCT FROM p_expected_scope->>'accountId' OR
    property_text IS DISTINCT FROM p_expected_scope->>'propertyId' THEN
  RAISE EXCEPTION 'offline_snapshot_calendar_scope_mismatch';
 END IF;
 PERFORM 1 FROM public.booking_channel_imported_objects
 WHERE connection_id=c.id AND provider=c.provider AND external_object_id=p_external_object_id
 AND matched_property_setup_id=c.property_setup_id AND matched_property_id=property_text FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'offline_snapshot_calendar_mapping_changed'; END IF;
 PERFORM 1 FROM public.booking_channel_import_runs
 WHERE id=p_run_id AND connection_id=c.id AND provider=c.provider
 AND status='running' AND import_type='incremental_sync' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'offline_snapshot_calendar_run_lost'; END IF;
 expected_lock:='channel-import:'||encode(sha256(convert_to(replace(jsonb_build_array(account_text,property_text)::text,', ',','),'UTF8')),'hex');
 SELECT expires_at INTO lease_expiry FROM public.booking_ops_alert_run_locks
 WHERE lock_scope=expected_lock AND owner_id=p_run_id FOR UPDATE;
 IF NOT FOUND OR lease_expiry<=clock_timestamp() THEN RAISE EXCEPTION 'offline_snapshot_calendar_lease_lost'; END IF;
 -- All writers now pass the row triggers and lock the same connection/property
 -- lease. Avoid a cross-property table-lock cycle with the outer transaction.
 IF lease_expiry<=clock_timestamp() THEN RAISE EXCEPTION 'offline_snapshot_calendar_lease_lost'; END IF;
 IF EXISTS (SELECT 1 FROM public.booking_channel_calendar_snapshots
    WHERE connection_id=c.id AND external_object_id=p_external_object_id AND date BETWEEN p_date_from AND p_date_to
    AND provider IS DISTINCT FROM c.provider) THEN RAISE EXCEPTION 'offline_snapshot_calendar_provider_conflict'; END IF;
 IF (SELECT count(*) FROM public.booking_channel_calendar_snapshots
    WHERE connection_id=c.id AND external_object_id=p_external_object_id AND date BETWEEN p_date_from AND p_date_to)>500 THEN
  RAISE EXCEPTION 'offline_snapshot_calendar_limit';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_rows) AS r(date date,availability_status text,min_stay integer,
    price_amount numeric,currency text,raw_snapshot jsonb)
    WHERE r.date IS NULL OR r.date NOT BETWEEN p_date_from AND p_date_to
    OR r.availability_status IS NULL OR r.availability_status NOT IN ('available','booked','blocked','unknown')
    OR jsonb_typeof(r.raw_snapshot) IS DISTINCT FROM 'object') OR
    (SELECT count(DISTINCT r.date) FROM jsonb_to_recordset(p_rows) AS r(date date))<>desired_count THEN
  RAISE EXCEPTION 'offline_snapshot_calendar_invalid_rows';
 END IF;
 -- Avito's accepted booking ledger is authoritative over a conflicting
 -- availability observation. Never reopen or delete the nights of a retained
 -- active booking just because a stale cancellation carried a newer snapshot.
 IF c.source_id='avito' THEN
   IF p_date_to-p_date_from>499 THEN RAISE EXCEPTION 'offline_snapshot_calendar_limit'; END IF;
   WITH incoming AS (SELECT value AS row,(value->>'date')::date AS day FROM jsonb_array_elements(p_rows)),
   busy AS (SELECT DISTINCT d::date AS day FROM public.booking_channel_imported_bookings b CROSS JOIN LATERAL generate_series(greatest(b.checkin_date,p_date_from)::timestamp,least(b.checkout_date-1,p_date_to)::timestamp,interval '1 day') d
     WHERE b.connection_id=c.id AND b.provider=c.provider AND b.external_object_id=p_external_object_id AND b.status IN ('confirmed','modified') AND b.checkin_date IS NOT NULL AND b.checkout_date IS NOT NULL AND b.checkin_date<=p_date_to AND b.checkout_date>p_date_from),
   merged AS (SELECT coalesce(i.day,b.day) AS day,CASE WHEN b.day IS NULL OR i.row->>'availability_status'='blocked' THEN i.row ELSE coalesce(i.row,jsonb_build_object('date',b.day,'min_stay',NULL,'price_amount',NULL,'currency',NULL,'raw_snapshot','{}'::jsonb))||jsonb_build_object('availability_status','booked','raw_snapshot',coalesce(i.row->'raw_snapshot','{}'::jsonb)||jsonb_build_object('accepted_booking_occupancy',true)) END AS row FROM incoming i FULL JOIN busy b USING(day))
   SELECT coalesce(jsonb_agg(row ORDER BY day),'[]'::jsonb) INTO p_rows FROM merged;
   desired_count:=jsonb_array_length(p_rows);IF desired_count>500 OR pg_column_size(p_rows)>1048576 THEN RAISE EXCEPTION 'offline_snapshot_calendar_limit'; END IF;
 END IF;
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',p_connection_id::text,true);PERFORM set_config('app.lease_kind','live',true);
 -- Preserve row IDs and creation timestamps. Upsert all desired dates, then
 -- delete absent dates from precisely this range. Both statements are atomic.
 INSERT INTO public.booking_channel_calendar_snapshots AS dst
 (connection_id,import_run_id,provider,external_object_id,date,availability_status,min_stay,price_amount,currency,raw_snapshot,updated_at)
 SELECT c.id,p_run_id,c.provider,p_external_object_id,r.date,r.availability_status,
 r.min_stay,r.price_amount,r.currency,r.raw_snapshot,clock_timestamp()
 FROM jsonb_to_recordset(p_rows) AS r(date date,availability_status text,min_stay integer,
 price_amount numeric,currency text,raw_snapshot jsonb)
 ON CONFLICT(connection_id,external_object_id,date) DO UPDATE SET
 import_run_id=excluded.import_run_id,availability_status=excluded.availability_status,
 min_stay=excluded.min_stay,price_amount=excluded.price_amount,currency=excluded.currency,
 raw_snapshot=excluded.raw_snapshot,updated_at=excluded.updated_at
 WHERE dst.provider=excluded.provider;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected<>desired_count THEN RAISE EXCEPTION 'offline_snapshot_calendar_changed'; END IF;
 DELETE FROM public.booking_channel_calendar_snapshots d
 WHERE d.connection_id=c.id AND d.provider=c.provider AND d.external_object_id=p_external_object_id
 AND d.date BETWEEN p_date_from AND p_date_to
 AND NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) AS r(date date) WHERE r.date=d.date);
 IF lease_expiry<=clock_timestamp() THEN RAISE EXCEPTION 'offline_snapshot_calendar_lease_lost'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_replace_calendar_atomic_v1(uuid,jsonb,uuid,jsonb,text,date,date,jsonb)
 FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_replace_calendar_atomic_v1(uuid,jsonb,uuid,jsonb,text,date,date,jsonb) TO service_role;
-- END ATOMIC OTA CALENDAR RPC
-- BEGIN OPERATIONAL PAYMENT CLAIM
-- Deliberately fail migration on pre-existing duplicate active orders;
-- operators must reconcile them rather than discard payable checkouts.
ALTER TABLE public.operational_payments ADD COLUMN IF NOT EXISTS listing_id text;
ALTER TABLE public.operational_payments ADD COLUMN IF NOT EXISTS request_key text;
ALTER TABLE public.operational_payments ADD COLUMN IF NOT EXISTS provider_idempotency_key text;
ALTER TABLE public.operational_payments ADD COLUMN IF NOT EXISTS provider_retry_until timestamptz;
ALTER TABLE public.operational_payments ADD COLUMN IF NOT EXISTS provider_description text;
ALTER TABLE public.operational_payments ADD COLUMN IF NOT EXISTS provider_merchant_ref text;
CREATE FUNCTION public.booking_payment_merchant_immutable_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.provider_merchant_ref IS DISTINCT FROM OLD.provider_merchant_ref THEN RAISE EXCEPTION 'payment_merchant_binding_immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER booking_payment_merchant_immutable_v1 BEFORE UPDATE OF provider_merchant_ref ON public.operational_payments FOR EACH ROW EXECUTE FUNCTION public.booking_payment_merchant_immutable_v1();

ALTER TABLE public.operational_payments ADD CONSTRAINT operational_payment_retry_window_v1 CHECK(provider_retry_until IS NULL OR (provider_retry_until>created_at AND provider_retry_until<=created_at+interval '23 hours' AND provider_idempotency_key=id));
CREATE UNIQUE INDEX operational_payment_provider_idempotency_once_v1 ON public.operational_payments(provider,provider_idempotency_key) WHERE provider_idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX operational_payment_provider_transaction_once_v1 ON public.operational_payments(provider,provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
ALTER TABLE public.operational_payments ADD CONSTRAINT operational_payment_pending_provider_key_v1 CHECK(status<>'PENDING_PROVIDER' OR (provider_idempotency_key IS NOT NULL AND provider_idempotency_key=id AND provider_transaction_id IS NULL AND payment_url IS NULL));
CREATE UNIQUE INDEX operational_payment_legacy_request_once_v1 ON public.operational_payments(request_key) WHERE request_key IS NOT NULL;
CREATE UNIQUE INDEX operational_payment_active_chat_once_v1 ON public.operational_payments(chat_id)
 WHERE chat_id IS NOT NULL AND status IN ('PENDING_PROVIDER','pending','requires_action');
CREATE UNIQUE INDEX operational_payment_active_booking_once_v1 ON public.operational_payments(property_id,reservation_id)
 WHERE property_id IS NOT NULL AND reservation_id IS NOT NULL AND status IN ('PENDING_PROVIDER','pending','requires_action');
CREATE FUNCTION public.booking_settle_verified_yookassa_v1(p_transaction_id text,p_amount numeric,p_currency text,p_status text,p_local_order_id text DEFAULT NULL,p_merchant_ref text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE r public.operational_payments%ROWTYPE;
BEGIN
 IF p_status IS NULL OR p_status NOT IN ('paid','cancelled') OR nullif(p_transaction_id,'') IS NULL OR p_amount IS NULL OR p_amount<=0 OR nullif(p_currency,'') IS NULL THEN RAISE EXCEPTION 'verified_payment_invalid'; END IF;
 SELECT * INTO r FROM public.operational_payments WHERE provider='yookassa' AND provider_transaction_id=p_transaction_id FOR UPDATE;
 IF NOT FOUND AND p_local_order_id IS NOT NULL THEN
  SELECT * INTO r FROM public.operational_payments WHERE id=p_local_order_id AND provider='yookassa' FOR UPDATE;
 END IF;
 IF r.id IS NULL OR r.amount IS DISTINCT FROM p_amount OR r.currency IS DISTINCT FROM p_currency OR (p_local_order_id IS NOT NULL AND r.id IS DISTINCT FROM p_local_order_id) THEN RAISE EXCEPTION 'verified_payment_binding_unavailable'; END IF;
 IF r.provider_merchant_ref IS NULL OR r.provider_merchant_ref IS DISTINCT FROM p_merchant_ref THEN RAISE EXCEPTION 'payment_merchant_binding_mismatch'; END IF;
 IF r.provider_transaction_id IS NULL THEN
  IF r.status IS DISTINCT FROM 'PENDING_PROVIDER' OR r.provider_idempotency_key IS DISTINCT FROM r.id OR p_local_order_id IS DISTINCT FROM r.id THEN RAISE EXCEPTION 'verified_payment_binding_unavailable'; END IF;
 ELSIF r.provider_transaction_id IS DISTINCT FROM p_transaction_id THEN RAISE EXCEPTION 'verified_payment_binding_unavailable'; END IF;
 IF r.status=p_status AND r.provider_transaction_id=p_transaction_id AND r.payment_url IS NULL THEN RETURN to_jsonb(r); END IF;
 IF r.status NOT IN ('PENDING_PROVIDER','pending','requires_action',p_status) THEN RAISE EXCEPTION 'verified_payment_status_conflict'; END IF;
 UPDATE public.operational_payments SET provider_transaction_id=p_transaction_id,status=p_status,payment_url=NULL,updated_at=clock_timestamp() WHERE id=r.id RETURNING * INTO r;
 RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.booking_settle_verified_yookassa_v1(text,numeric,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_settle_verified_yookassa_v1(text,numeric,text,text,text,text) TO service_role;
-- END OPERATIONAL PAYMENT CLAIM
-- BEGIN CHANNEL IMPORT RECORD FENCE
CREATE FUNCTION public.booking_cm_renew_live_lease_v1(p_lock_scope text,p_owner_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
BEGIN
 IF p_lock_scope !~ '^channel-import:[a-f0-9]{64}$' OR p_owner_id IS NULL THEN RETURN false; END IF;
 UPDATE public.booking_ops_alert_run_locks SET expires_at=clock_timestamp()+interval '900 seconds'
 WHERE lock_scope=p_lock_scope AND owner_id=p_owner_id AND expires_at>clock_timestamp();
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_renew_live_lease_v1(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_renew_live_lease_v1(text,uuid) TO service_role;

CREATE FUNCTION public.booking_cm_assert_record_lease_v1(p_scope jsonb,p_run_id uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE c public.booking_channel_manager_connections%ROWTYPE; deadline timestamptz; lock_key text; run_kind text; run_meta jsonb;
BEGIN
 IF jsonb_typeof(p_scope) IS DISTINCT FROM 'object' OR p_run_id IS NULL OR nullif(p_scope->>'accountId','') IS NULL OR nullif(p_scope->>'propertyId','') IS NULL THEN RAISE EXCEPTION 'channel_import_scope_invalid'; END IF;
 SELECT * INTO c FROM public.booking_channel_manager_connections WHERE id::text=p_scope->>'connectionId' FOR SHARE;
 IF NOT FOUND OR c.owner_setup_id::text IS DISTINCT FROM p_scope->>'ownerSetupId' OR c.property_setup_id::text IS DISTINCT FROM p_scope->>'propertySetupId' OR (c.metadata->>'accountId' IS NOT NULL AND c.metadata->>'accountId' IS DISTINCT FROM p_scope->>'accountId') THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 PERFORM 1 FROM public.booking_property_setup_profiles s JOIN public.properties p ON p.id::text=s.property_id WHERE s.id=c.property_setup_id AND s.owner_setup_id=c.owner_setup_id AND p.id::text=p_scope->>'propertyId' AND p.account_id::text=p_scope->>'accountId' FOR SHARE OF s,p;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 SELECT import_type,metadata INTO run_kind,run_meta FROM public.booking_channel_import_runs WHERE id=p_run_id AND connection_id=c.id AND provider=c.provider AND status='running' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_run_lost'; END IF;
 IF run_kind='reconciliation_recovery' AND c.source_id IN ('avito','sutochno') AND (c.metadata?'cm02OfflineWriteFence' OR c.metadata?'cm02OfflineInitial') THEN RAISE EXCEPTION 'authoritative_resync_required'; END IF;
 IF run_kind='manual_snapshot' AND run_meta->>'manualBookingCreate'='true' THEN
   IF NOT EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings WHERE id::text=run_meta->>'importedBookingId' AND connection_id=c.id AND provider=c.provider) THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 ELSIF run_kind NOT IN ('initial_sync','incremental_sync','reconciliation_recovery') OR c.metadata->'liveSyncLease'->>'runId' IS DISTINCT FROM p_run_id::text OR c.metadata->'liveSyncLease'->>'status' IS DISTINCT FROM 'held' THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 lock_key:='channel-import:'||encode(sha256(convert_to(replace(jsonb_build_array(p_scope->>'accountId',p_scope->>'propertyId')::text,', ',','),'UTF8')),'hex');
 SELECT expires_at INTO deadline FROM public.booking_ops_alert_run_locks WHERE lock_scope=lock_key AND owner_id=p_run_id FOR UPDATE;
 IF NOT FOUND OR deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',c.id::text,true);PERFORM set_config('app.lease_kind','live',true);
 RETURN deadline;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_assert_record_lease_v1(jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_assert_record_lease_v1(jsonb,uuid) TO service_role;

CREATE FUNCTION public.booking_cm_write_record_fenced_v1(p_scope jsonb,p_run_id uuid,p_record_id uuid,p_values jsonb,p_create boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE deadline timestamptz; cols text; assignments text; result jsonb;
BEGIN
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',p_scope->>'connectionId',true);PERFORM set_config('app.lease_kind','live',true);
 IF p_record_id IS NULL OR p_create IS NULL OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR p_values='{}'::jsonb OR pg_column_size(p_values)>65536 THEN RAISE EXCEPTION 'channel_import_record_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_values) AS k(key) WHERE NOT (key=ANY(ARRAY['id','account_id','property_id','booking_id','guest_name','guest_phone','guest_email','guest_telegram','unit_id','property_label','ota_source','check_in_at','check_out_at','ops_status','manual_next_action','is_blocked','blocker_reason','documents_status','contract_status','deposit_status','mvd_status','checkin_readiness_status','unit_readiness_status','notes','guest_count','payment_status','document_required','document_collected','document_verification_status','document_notes','contract_required','contract_provider','contract_intake_status','contract_link','contract_notes','deposit_required','deposit_amount','deposit_intake_status','deposit_payment_method','deposit_notes','mvd_required','mvd_data_status','mvd_confirmation_link','mvd_notes','created_at','updated_at','reservation_metadata','normalized_status','cancelled_at','cancellation_reason','availability_status']))) THEN RAISE EXCEPTION 'channel_import_record_field_denied'; END IF;
 IF p_create THEN
  IF p_values->>'id' IS DISTINCT FROM p_record_id::text OR p_values->>'account_id' IS DISTINCT FROM p_scope->>'accountId' OR p_values->>'property_id' IS DISTINCT FROM p_scope->>'propertyId' THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
  SELECT string_agg(format('%I',key),',' ORDER BY key) INTO cols FROM jsonb_object_keys(p_values) AS k(key);
  EXECUTE format('INSERT INTO public.booking_ops_records(%s) SELECT %s FROM jsonb_populate_record(NULL::public.booking_ops_records,$1) RETURNING to_jsonb(booking_ops_records)',cols,cols) INTO result USING p_values;
 ELSE
  IF p_values ?| ARRAY['id','account_id','created_at','reservation_metadata'] OR (p_values?'property_id' AND p_values->>'property_id' IS DISTINCT FROM p_scope->>'propertyId') THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
  -- Serialize physical lifecycle decisions against ordinary/manual row writers.
  -- SELECT FOR UPDATE rereads a committed concurrent check-in before cancelling.
  IF p_values->>'normalized_status'='cancelled' THEN
   PERFORM 1 FROM public.booking_ops_records b WHERE b.id=p_record_id AND b.account_id::text=p_scope->>'accountId' AND b.property_id::text=p_scope->>'propertyId' AND b.normalized_status::text IN ('checked_in','checked_out') FOR UPDATE;
   IF FOUND THEN RAISE EXCEPTION 'physical_lifecycle_operator_review_required'; END IF;
   PERFORM 1 FROM public.booking_ops_records b WHERE b.id=p_record_id AND b.account_id::text=p_scope->>'accountId' AND b.property_id::text=p_scope->>'propertyId' FOR UPDATE;
   IF EXISTS(SELECT 1 FROM public.booking_ops_records b WHERE b.id=p_record_id AND b.normalized_status::text IN ('checked_in','checked_out')) THEN RAISE EXCEPTION 'physical_lifecycle_operator_review_required'; END IF;
  END IF;
  SELECT string_agg(format('%I=src.%I',key,key),',' ORDER BY key) INTO assignments FROM jsonb_object_keys(p_values) AS k(key);
  EXECUTE format('UPDATE public.booking_ops_records b SET %s FROM jsonb_populate_record(NULL::public.booking_ops_records,$1) src WHERE b.id=$2 AND b.account_id::text=$3 AND b.property_id::text=$4 RETURNING to_jsonb(b)',assignments) INTO result USING p_values,p_record_id,p_scope->>'accountId',p_scope->>'propertyId';
 END IF;
 IF result IS NULL THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
 IF NOT p_create AND p_values->>'normalized_status'='cancelled' THEN
   UPDATE public.booking_availability_holds SET status='released',updated_at=clock_timestamp()
   WHERE booking_id=p_record_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId';
 END IF;
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_write_record_fenced_v1(jsonb,uuid,uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_write_record_fenced_v1(jsonb,uuid,uuid,jsonb,boolean) TO service_role;

CREATE FUNCTION public.booking_cm_release_holds_fenced_v1(p_scope jsonb,p_run_id uuid,p_record_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE deadline timestamptz;
BEGIN
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',p_scope->>'connectionId',true);PERFORM set_config('app.lease_kind','live',true);
 PERFORM 1 FROM public.booking_ops_records WHERE id=p_record_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
 UPDATE public.booking_availability_holds SET status='released',updated_at=clock_timestamp() WHERE booking_id=p_record_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId';
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_release_holds_fenced_v1(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_release_holds_fenced_v1(jsonb,uuid,uuid) TO service_role;

CREATE FUNCTION public.booking_cm_create_hold_fenced_v1(p_scope jsonb,p_run_id uuid,p_property_setup_id uuid,p_property_id text,p_booking_id uuid,p_source text,p_date_from date,p_date_to date,p_hold_expires_at timestamptz,p_safe_summary text,p_metadata jsonb,p_idempotency_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE deadline timestamptz; result jsonb;
BEGIN
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',p_scope->>'connectionId',true);PERFORM set_config('app.lease_kind','live',true);
 IF p_property_id IS DISTINCT FROM p_scope->>'propertyId' OR (p_property_setup_id IS NOT NULL AND p_property_setup_id::text IS DISTINCT FROM p_scope->>'propertySetupId') THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
 result:=public.create_booking_availability_hold_atomic_account_v1(p_scope->>'accountId',p_property_setup_id,p_property_id,p_booking_id,p_source,p_date_from,p_date_to,p_hold_expires_at,p_safe_summary,p_metadata,p_idempotency_key);
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_create_hold_fenced_v1(jsonb,uuid,uuid,text,uuid,text,date,date,timestamptz,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_create_hold_fenced_v1(jsonb,uuid,uuid,text,uuid,text,date,date,timestamptz,text,jsonb,text) TO service_role;
-- END CHANNEL IMPORT RECORD FENCE
-- BEGIN OTA RECEIVED EVENT LEDGER
-- The receipt is for the normalized imported row, not a claim that the
-- downstream Booking Ops/lifecycle mutation has committed.
ALTER TABLE public.booking_channel_imported_bookings ADD COLUMN IF NOT EXISTS external_revision bigint;
-- Snapshot order is coverage evidence, not a provider booking revision.
ALTER TABLE public.booking_channel_imported_bookings ADD COLUMN snapshot_revision bigint;
ALTER TABLE public.booking_channel_imported_bookings ADD COLUMN snapshot_absence_revision bigint;
ALTER TABLE public.booking_channel_imported_bookings ADD CONSTRAINT booking_cm_snapshot_revision_range_v1 CHECK(snapshot_revision IS NULL OR snapshot_revision BETWEEN 1 AND 9007199254740991);
ALTER TABLE public.booking_channel_imported_bookings ADD CONSTRAINT booking_cm_snapshot_absence_range_v1 CHECK(snapshot_absence_revision IS NULL OR (snapshot_absence_revision BETWEEN 1 AND 9007199254740991 AND snapshot_revision IS NOT NULL AND snapshot_absence_revision<=snapshot_revision AND status='cancelled'));

ALTER TABLE public.booking_channel_imported_bookings ADD CONSTRAINT booking_cm_source_revision_range_v1 CHECK(external_revision IS NULL OR external_revision BETWEEN 1 AND 9007199254740991);
CREATE TABLE public.booking_cm_received_events_v1(
 received_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 connection_id uuid NOT NULL REFERENCES public.booking_channel_manager_connections(id) ON DELETE CASCADE,
 provider text NOT NULL,
 external_booking_id text NOT NULL,
 canonical_payload_hash text NOT NULL CHECK(canonical_payload_hash ~ '^[0-9a-f]{64}$'),
 external_revision bigint,
 snapshot_revision bigint,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.booking_cm_received_events_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_cm_received_events_v1 FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.booking_cm_received_events_v1 TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.booking_cm_received_events_v1_received_seq_seq TO service_role;
CREATE INDEX booking_cm_received_event_hash_v1 ON public.booking_cm_received_events_v1(connection_id,provider,external_booking_id,canonical_payload_hash);
CREATE UNIQUE INDEX booking_cm_received_event_revision_v1 ON public.booking_cm_received_events_v1(connection_id,provider,external_booking_id,external_revision) WHERE external_revision IS NOT NULL;
CREATE UNIQUE INDEX booking_cm_received_snapshot_revision_v1 ON public.booking_cm_received_events_v1(connection_id,provider,external_booking_id,snapshot_revision) WHERE snapshot_revision IS NOT NULL AND external_revision IS NULL;
CREATE FUNCTION public.booking_cm_canonical_import_hash_v1(b public.booking_channel_imported_bookings)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(b.external_object_id,b.checkin_date,b.checkout_date,b.guest_count,b.status)::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION public.booking_cm_canonical_import_hash_v1(public.booking_channel_imported_bookings) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_canonical_import_hash_v1(public.booking_channel_imported_bookings) TO service_role;
INSERT INTO public.booking_cm_received_events_v1(connection_id,provider,external_booking_id,canonical_payload_hash,external_revision)
 SELECT b.connection_id,b.provider,b.external_booking_id,public.booking_cm_canonical_import_hash_v1(b),b.external_revision FROM public.booking_channel_imported_bookings b;
CREATE FUNCTION public.booking_cm_receive_event_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE incoming text; previous text; max_revision bigint; max_snapshot bigint; coverage_event boolean:=false;
BEGIN
 incoming:=public.booking_cm_canonical_import_hash_v1(NEW);
 IF TG_OP='UPDATE' THEN
   IF NEW.connection_id<>OLD.connection_id OR NEW.provider<>OLD.provider OR NEW.external_booking_id<>OLD.external_booking_id OR (OLD.external_object_id IS NOT NULL AND NEW.external_object_id IS DISTINCT FROM OLD.external_object_id) THEN RAISE EXCEPTION 'channel_import_event_scope_changed'; END IF;
   previous:=public.booking_cm_canonical_import_hash_v1(OLD);
   IF NEW.snapshot_absence_revision IS NOT NULL AND NEW.snapshot_absence_revision IS DISTINCT FROM OLD.snapshot_absence_revision THEN
     -- Validated by the BEFORE trigger against the currently fenced snapshot.
     coverage_event:=true;
   ELSIF incoming=previous AND NEW.external_revision IS NOT DISTINCT FROM OLD.external_revision THEN RETURN NEW;
   END IF;
   IF OLD.status='cancelled' AND NEW.status<>'cancelled' AND NOT (coalesce(NEW.raw_snapshot->>'source_status','')='restored' AND ((NEW.external_revision IS NOT NULL AND NEW.external_revision>coalesce(OLD.external_revision,0)) OR (OLD.external_revision IS NULL AND NEW.external_revision IS NULL AND NEW.snapshot_revision>coalesce(OLD.snapshot_revision,0)))) THEN RAISE EXCEPTION 'channel_import_terminal_transition'; END IF;
   IF OLD.status IN ('confirmed','modified') AND NEW.status IN ('new','unknown') THEN RAISE EXCEPTION 'channel_import_invalid_status_transition'; END IF;
 END IF;
 IF coverage_event OR NEW.external_revision IS NULL AND NEW.snapshot_revision IS NOT NULL THEN
   SELECT max(snapshot_revision) INTO max_snapshot FROM public.booking_cm_received_events_v1 WHERE connection_id=NEW.connection_id AND provider=NEW.provider AND external_booking_id=NEW.external_booking_id;
   IF max_snapshot IS NOT NULL AND NEW.snapshot_revision<=max_snapshot THEN RAISE EXCEPTION 'channel_import_snapshot_stale_revision'; END IF;
   INSERT INTO public.booking_cm_received_events_v1(connection_id,provider,external_booking_id,canonical_payload_hash,snapshot_revision) VALUES(NEW.connection_id,NEW.provider,NEW.external_booking_id,incoming,NEW.snapshot_revision);
   RETURN NEW;
 END IF;
 SELECT max(external_revision) INTO max_revision FROM public.booking_cm_received_events_v1 WHERE connection_id=NEW.connection_id AND provider=NEW.provider AND external_booking_id=NEW.external_booking_id;
 IF max_revision IS NOT NULL AND (NEW.external_revision IS NULL OR NEW.external_revision<=max_revision) THEN RAISE EXCEPTION 'channel_import_event_stale_revision'; END IF;
 IF NEW.external_revision IS NULL AND EXISTS(SELECT 1 FROM public.booking_cm_received_events_v1 WHERE connection_id=NEW.connection_id AND provider=NEW.provider AND external_booking_id=NEW.external_booking_id AND canonical_payload_hash=incoming) THEN RAISE EXCEPTION 'channel_import_event_unversioned_replay'; END IF;
 INSERT INTO public.booking_cm_received_events_v1(connection_id,provider,external_booking_id,canonical_payload_hash,external_revision,snapshot_revision)
 VALUES(NEW.connection_id,NEW.provider,NEW.external_booking_id,incoming,NEW.external_revision,NEW.snapshot_revision);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_receive_event_guard_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_receive_event_guard_v1() TO service_role;
CREATE TRIGGER booking_cm_received_event_guard_v1 AFTER INSERT OR UPDATE OF connection_id,provider,external_booking_id,external_object_id,guest_safe_name,guest_contact_ref,checkin_date,checkout_date,guest_count,status,external_revision,snapshot_revision,snapshot_absence_revision ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.booking_cm_receive_event_guard_v1();
ALTER TABLE public.booking_channel_imported_bookings ADD COLUMN IF NOT EXISTS contact_revision bigint;
ALTER TABLE public.booking_channel_imported_bookings ADD COLUMN IF NOT EXISTS contact_payload_hash text;
ALTER TABLE public.booking_channel_imported_bookings ADD CONSTRAINT booking_cm_contact_revision_range_v1 CHECK(contact_revision IS NULL OR contact_revision BETWEEN 1 AND 9007199254740991);
CREATE FUNCTION public.booking_cm_contact_hash_v1(p_name text,p_ref text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(p_name,p_ref)::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION public.booking_cm_contact_hash_v1(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_contact_hash_v1(text,text) TO service_role;
-- external_revision is the booking revision only. Never infer a contact revision from it.
UPDATE public.booking_channel_imported_bookings SET contact_payload_hash=public.booking_cm_contact_hash_v1(guest_safe_name,guest_contact_ref);
ALTER TABLE public.booking_channel_imported_bookings ALTER COLUMN contact_payload_hash SET NOT NULL;
ALTER TABLE public.booking_channel_imported_bookings ADD CONSTRAINT booking_cm_contact_hash_format_v1 CHECK(contact_payload_hash ~ '^[a-f0-9]{64}$');
CREATE TABLE public.booking_cm_contact_events_v1(
 received_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 connection_id uuid NOT NULL REFERENCES public.booking_channel_manager_connections(id) ON DELETE CASCADE,
 provider text NOT NULL,external_booking_id text NOT NULL,contact_payload_hash text NOT NULL CHECK(contact_payload_hash ~ '^[a-f0-9]{64}$'),contact_revision bigint,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.booking_cm_contact_events_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_cm_contact_events_v1 FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.booking_cm_contact_events_v1 TO service_role;
GRANT USAGE,SELECT ON SEQUENCE public.booking_cm_contact_events_v1_received_seq_seq TO service_role;
CREATE INDEX booking_cm_contact_event_hash_v1 ON public.booking_cm_contact_events_v1(connection_id,provider,external_booking_id,contact_payload_hash);
CREATE UNIQUE INDEX booking_cm_contact_event_revision_v1 ON public.booking_cm_contact_events_v1(connection_id,provider,external_booking_id,contact_revision) WHERE contact_revision IS NOT NULL;
INSERT INTO public.booking_cm_contact_events_v1(connection_id,provider,external_booking_id,contact_payload_hash,contact_revision)
 SELECT connection_id,provider,external_booking_id,contact_payload_hash,contact_revision FROM public.booking_channel_imported_bookings;
CREATE FUNCTION public.booking_cm_contact_prepare_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE incoming_hash text; booking_changed boolean; booking_fresh boolean; contact_fresh boolean; snapshot_fresh boolean; absence_fresh boolean;
BEGIN
 -- Only the source-bound, lease-fenced SQL import may advance coverage order.
 IF NEW.snapshot_revision IS NOT NULL AND (TG_OP='INSERT' OR NEW.snapshot_revision IS DISTINCT FROM OLD.snapshot_revision) THEN
   IF NOT EXISTS(SELECT 1 FROM public.booking_channel_manager_connections c WHERE c.id=NEW.connection_id AND c.provider='other' AND c.source_id IN ('sutochno','avito') AND c.metadata->'cm02OfflineWriteFence'->>'revision'=NEW.snapshot_revision::text AND c.metadata->'liveSyncLease'->>'runId'=NEW.import_run_id::text AND c.metadata->'liveSyncLease'->>'status'='held') THEN RAISE EXCEPTION 'channel_import_snapshot_authority_required'; END IF;
   IF TG_OP='UPDATE' AND OLD.snapshot_revision IS NOT NULL AND NEW.snapshot_revision<OLD.snapshot_revision THEN RAISE EXCEPTION 'channel_import_snapshot_stale_revision'; END IF;
 END IF;
 IF TG_OP='INSERT' THEN
   IF NEW.snapshot_absence_revision IS NOT NULL THEN RAISE EXCEPTION 'channel_import_snapshot_absence_unknown'; END IF;
   NEW.contact_payload_hash:=public.booking_cm_contact_hash_v1(NEW.guest_safe_name,NEW.guest_contact_ref);
   RETURN NEW;
 END IF;
 IF NEW.connection_id IS DISTINCT FROM OLD.connection_id OR NEW.provider IS DISTINCT FROM OLD.provider OR NEW.external_booking_id IS DISTINCT FROM OLD.external_booking_id OR (OLD.external_object_id IS NOT NULL AND NEW.external_object_id IS DISTINCT FROM OLD.external_object_id) THEN RAISE EXCEPTION 'channel_import_event_scope_changed'; END IF;
 -- A missing field is not a request to erase a verified contact.
 NEW.guest_safe_name:=coalesce(NEW.guest_safe_name,OLD.guest_safe_name);
 NEW.guest_contact_ref:=coalesce(NEW.guest_contact_ref,OLD.guest_contact_ref);
 incoming_hash:=public.booking_cm_contact_hash_v1(NEW.guest_safe_name,NEW.guest_contact_ref);
 booking_changed:=public.booking_cm_canonical_import_hash_v1(NEW) IS DISTINCT FROM public.booking_cm_canonical_import_hash_v1(OLD);
 snapshot_fresh:=NEW.snapshot_revision IS NOT NULL AND (OLD.snapshot_revision IS NULL OR NEW.snapshot_revision>OLD.snapshot_revision);
 absence_fresh:=NEW.snapshot_absence_revision IS NOT NULL AND NEW.snapshot_absence_revision IS DISTINCT FROM OLD.snapshot_absence_revision;
 IF absence_fresh THEN
   IF NOT snapshot_fresh OR NEW.snapshot_absence_revision<>NEW.snapshot_revision OR NEW.status<>'cancelled' OR OLD.status='cancelled' OR NEW.external_revision IS DISTINCT FROM OLD.external_revision OR NEW.contact_revision IS DISTINCT FROM OLD.contact_revision OR NEW.checkin_date IS DISTINCT FROM OLD.checkin_date OR NEW.checkout_date IS DISTINCT FROM OLD.checkout_date OR NEW.guest_count IS DISTINCT FROM OLD.guest_count OR incoming_hash IS DISTINCT FROM OLD.contact_payload_hash THEN RAISE EXCEPTION 'channel_import_snapshot_absence_invalid'; END IF;
   NEW.contact_payload_hash:=OLD.contact_payload_hash;RETURN NEW;
 END IF;
 booking_fresh:=(NEW.external_revision IS NOT NULL AND (OLD.external_revision IS NULL OR NEW.external_revision>OLD.external_revision)) OR (OLD.external_revision IS NULL AND NEW.external_revision IS NULL AND snapshot_fresh);
 contact_fresh:=NEW.contact_revision IS NOT NULL AND (OLD.contact_revision IS NULL OR NEW.contact_revision>OLD.contact_revision);
 -- A fresh contact observation is independent of an absent/stale booking
 -- revision. Never let the stale half alter booking state or raw evidence.
 IF (OLD.external_revision IS NOT NULL OR OLD.snapshot_revision IS NOT NULL) AND NOT booking_fresh THEN
   IF booking_changed AND NOT contact_fresh THEN RAISE EXCEPTION 'channel_import_event_stale_revision'; END IF;
   NEW.external_object_id:=OLD.external_object_id;NEW.checkin_date:=OLD.checkin_date;NEW.checkout_date:=OLD.checkout_date;NEW.guest_count:=OLD.guest_count;NEW.status:=OLD.status;NEW.raw_snapshot:=OLD.raw_snapshot;
   NEW.external_revision:=OLD.external_revision;NEW.snapshot_absence_revision:=OLD.snapshot_absence_revision;
 ELSIF booking_fresh THEN NEW.snapshot_absence_revision:=NULL;
 END IF;
 NEW.snapshot_revision:=greatest(OLD.snapshot_revision,NEW.snapshot_revision);
 -- No observation may promote a contact revision from the booking revision.
 IF OLD.contact_revision IS NOT NULL AND NOT contact_fresh THEN
   IF incoming_hash IS DISTINCT FROM OLD.contact_payload_hash AND NOT booking_fresh THEN RAISE EXCEPTION 'channel_import_contact_stale_revision'; END IF;
   -- Keep booking evidence (including an explicitly authorized restore) while
   -- discarding only the stale contact half of the incoming normalized row.
   NEW.raw_snapshot:=coalesce(NEW.raw_snapshot,'{}'::jsonb)-ARRAY['guest_safe_name','guest_contact_ref','guestSafeName','guestContactRef','contact_revision','contactRevision'];
   NEW.guest_safe_name:=OLD.guest_safe_name;NEW.guest_contact_ref:=OLD.guest_contact_ref;NEW.contact_revision:=OLD.contact_revision;
 END IF;
 -- Canonical contact evidence always reflects the accepted half, regardless of
 -- whether the booking half was accepted. Do not copy stale contact evidence.
 NEW.raw_snapshot:=(coalesce(NEW.raw_snapshot,'{}'::jsonb)-ARRAY['guest_safe_name','guest_contact_ref','guestSafeName','guestContactRef','contact_revision','contactRevision'])||jsonb_strip_nulls(jsonb_build_object('guest_safe_name',NEW.guest_safe_name,'guest_contact_ref',NEW.guest_contact_ref,'contact_revision',NEW.contact_revision));
 NEW.contact_payload_hash:=public.booking_cm_contact_hash_v1(NEW.guest_safe_name,NEW.guest_contact_ref);
 IF NEW.contact_revision IS DISTINCT FROM OLD.contact_revision THEN NEW.updated_at:=clock_timestamp(); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_contact_prepare_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_contact_prepare_v1() TO service_role;
CREATE TRIGGER booking_cm_contact_prepare_v1 BEFORE INSERT OR UPDATE ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.booking_cm_contact_prepare_v1();
CREATE FUNCTION public.booking_cm_contact_receive_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE max_revision bigint;
BEGIN
 IF TG_OP='UPDATE' AND NEW.contact_payload_hash=OLD.contact_payload_hash AND NEW.contact_revision IS NOT DISTINCT FROM OLD.contact_revision THEN RETURN NEW; END IF;
 SELECT max(contact_revision) INTO max_revision FROM public.booking_cm_contact_events_v1 WHERE connection_id=NEW.connection_id AND provider=NEW.provider AND external_booking_id=NEW.external_booking_id;
 IF max_revision IS NOT NULL AND (NEW.contact_revision IS NULL OR NEW.contact_revision<=max_revision) THEN RAISE EXCEPTION 'channel_import_contact_stale_revision'; END IF;
 IF NEW.contact_revision IS NULL AND EXISTS(SELECT 1 FROM public.booking_cm_contact_events_v1 WHERE connection_id=NEW.connection_id AND provider=NEW.provider AND external_booking_id=NEW.external_booking_id AND contact_payload_hash=NEW.contact_payload_hash) THEN RAISE EXCEPTION 'channel_import_contact_unversioned_replay'; END IF;
 INSERT INTO public.booking_cm_contact_events_v1(connection_id,provider,external_booking_id,contact_payload_hash,contact_revision) VALUES(NEW.connection_id,NEW.provider,NEW.external_booking_id,NEW.contact_payload_hash,NEW.contact_revision);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_contact_receive_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_contact_receive_v1() TO service_role;
CREATE TRIGGER booking_cm_contact_receive_v1 AFTER INSERT OR UPDATE ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.booking_cm_contact_receive_v1();
-- END OTA RECEIVED EVENT LEDGER
-- BEGIN ATOMIC SUTOCHNO IMPORT STAGE
-- Imported booking rows, event receipts, availability and pricing share one
-- transaction. Booking Ops lifecycle is deliberately not certified by this RPC.
CREATE FUNCTION public.booking_cm_replace_sutochno_import_atomic_v1(
 p_connection_id uuid,p_expected_scope jsonb,p_run_id uuid,p_expected_fence jsonb,
 p_external_object_id text,p_date_from date,p_date_to date,p_rows jsonb,p_bookings jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE deadline timestamptz; expected_count int; affected int; absence_count int; revision bigint;
BEGIN
 IF p_external_object_id NOT LIKE 'sutochno:%' OR jsonb_typeof(p_bookings) IS DISTINCT FROM 'array' OR pg_column_size(p_bookings)>1048576 THEN RAISE EXCEPTION 'sutochno_snapshot_invalid'; END IF;
 expected_count:=jsonb_array_length(p_bookings);
 IF expected_count>500 THEN RAISE EXCEPTION 'sutochno_snapshot_limit'; END IF;
 -- The existing calendar RPC takes the exact connection, run, scope, mapping,
 -- property lease and calendar locks. If a later booking fails, its writes
 -- and receipts roll back together with the calendar, never partially commit.
 IF public.booking_cm_replace_calendar_atomic_v1(p_connection_id,p_expected_scope,p_run_id,p_expected_fence,p_external_object_id,p_date_from,p_date_to,p_rows) IS DISTINCT FROM true THEN RAISE EXCEPTION 'sutochno_snapshot_calendar_failed'; END IF;
 deadline:=public.booking_cm_assert_record_lease_v1(p_expected_scope,p_run_id);
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',p_connection_id::text,true);PERFORM set_config('app.lease_kind','live',true);
 revision:=(p_expected_fence->>'revision')::bigint;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_bookings) AS b(external_booking_id text,external_object_id text,checkin_date date,checkout_date date,status text,guest_count int)
 WHERE b.external_booking_id IS NULL OR b.external_booking_id NOT LIKE 'sutochno:%' OR length(b.external_booking_id)>512 OR b.external_object_id IS DISTINCT FROM p_external_object_id OR b.checkin_date IS NULL OR b.checkout_date IS NULL OR NOT isfinite(b.checkin_date) OR NOT isfinite(b.checkout_date) OR b.checkout_date<=b.checkin_date OR b.status IS NULL OR b.status NOT IN ('new','confirmed','modified','cancelled') OR (b.guest_count IS NOT NULL AND b.guest_count NOT BETWEEN 1 AND 1000))
 OR (SELECT count(DISTINCT b.external_booking_id) FROM jsonb_to_recordset(p_bookings) AS b(external_booking_id text))<>expected_count THEN RAISE EXCEPTION 'sutochno_snapshot_booking_invalid'; END IF;
 -- Same connection and property lease serialize these rows, not unrelated properties.
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_bookings) b WHERE b?'snapshot_absent' AND b->'snapshot_absent' IS DISTINCT FROM 'true'::jsonb) THEN RAISE EXCEPTION 'channel_import_snapshot_absence_invalid'; END IF;
 IF EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings b JOIN jsonb_to_recordset(p_bookings) AS r(external_booking_id text) USING(external_booking_id)
 WHERE b.connection_id=p_connection_id AND (b.provider IS DISTINCT FROM 'other' OR b.external_object_id IS DISTINCT FROM p_external_object_id OR (b.matched_property_setup_id IS NOT NULL AND b.matched_property_setup_id::text IS DISTINCT FROM p_expected_scope->>'propertySetupId') OR (b.matched_booking_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.booking_ops_records o WHERE o.id=b.matched_booking_id AND o.account_id::text=p_expected_scope->>'accountId' AND o.property_id::text=p_expected_scope->>'propertyId')))) THEN RAISE EXCEPTION 'sutochno_snapshot_booking_scope_mismatch'; END IF;
 INSERT INTO public.booking_channel_imported_bookings AS dst(connection_id,import_run_id,provider,external_booking_id,external_object_id,checkin_date,checkout_date,guest_count,status,guest_safe_name,guest_contact_ref,external_revision,snapshot_revision,contact_revision,raw_snapshot,updated_at)
 SELECT p_connection_id,p_run_id,'other',b->>'external_booking_id',p_external_object_id,(b->>'checkin_date')::date,(b->>'checkout_date')::date,(b->>'guest_count')::int,b->>'status',b->>'guest_safe_name',b->>'guest_contact_ref',(b->>'external_revision')::bigint,revision,(b->>'contact_revision')::bigint,b,clock_timestamp() FROM jsonb_array_elements(p_bookings) b WHERE NOT (b?'snapshot_absent')
 ON CONFLICT(connection_id,external_booking_id) DO UPDATE SET import_run_id=excluded.import_run_id,checkin_date=excluded.checkin_date,checkout_date=excluded.checkout_date,guest_count=excluded.guest_count,status=excluded.status,guest_safe_name=excluded.guest_safe_name,guest_contact_ref=excluded.guest_contact_ref,external_revision=excluded.external_revision,snapshot_revision=excluded.snapshot_revision,contact_revision=excluded.contact_revision,raw_snapshot=excluded.raw_snapshot,updated_at=excluded.updated_at
 WHERE dst.provider=excluded.provider AND dst.external_object_id=excluded.external_object_id;
 GET DIAGNOSTICS affected=ROW_COUNT;
 -- A disappeared stay is a coverage transition, not a manufactured provider
 -- event. Preserve original dates, guest count and both provider watermarks.
 UPDATE public.booking_channel_imported_bookings b SET status='cancelled',import_run_id=p_run_id,snapshot_revision=revision,snapshot_absence_revision=revision,raw_snapshot=coalesce(b.raw_snapshot,'{}'::jsonb)||jsonb_build_object('source_status','snapshot_absent','snapshot_absence_revision',revision),updated_at=clock_timestamp()
 FROM jsonb_array_elements(p_bookings) r WHERE r->'snapshot_absent'='true'::jsonb AND r->>'status'='cancelled' AND b.connection_id=p_connection_id AND b.provider='other' AND b.external_object_id=p_external_object_id AND b.external_booking_id=r->>'external_booking_id' AND b.status<>'cancelled' AND b.checkin_date>=p_date_from AND b.checkout_date<=p_date_to+1 AND b.checkin_date=(r->>'checkin_date')::date AND b.checkout_date=(r->>'checkout_date')::date;
 GET DIAGNOSTICS absence_count=ROW_COUNT;
 IF affected+absence_count<>expected_count THEN RAISE EXCEPTION 'sutochno_snapshot_booking_changed'; END IF;
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_replace_sutochno_import_atomic_v1(uuid,jsonb,uuid,jsonb,text,date,date,jsonb,jsonb) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_replace_sutochno_import_atomic_v1(uuid,jsonb,uuid,jsonb,text,date,date,jsonb,jsonb) TO service_role;
-- END ATOMIC SUTOCHNO IMPORT STAGE
-- BEGIN OFFLINE REVISION FENCE CAS
CREATE FUNCTION public.booking_cm_publish_offline_fence_v1(p_scope jsonb,p_run_id uuid,p_fence jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE c public.booking_channel_manager_connections%ROWTYPE; prior jsonb; deadline timestamptz; result jsonb;
BEGIN
 IF jsonb_typeof(p_fence) IS DISTINCT FROM 'object' OR NOT coalesce((p_fence->>'scope') ~ '^[a-f0-9]{64}$',false) OR NOT coalesce((p_fence->>'digest') ~ '^[a-f0-9]{64}$',false) OR NOT coalesce((p_fence->>'revision') ~ '^[1-9][0-9]{0,15}$',false) OR (p_fence->>'revision')::numeric>9007199254740991 OR coalesce(p_fence->>'kind','') NOT IN ('initial','incremental') THEN RAISE EXCEPTION 'offline_snapshot_write_fence_invalid'; END IF;
 SELECT * INTO c FROM public.booking_channel_manager_connections WHERE id::text=p_scope->>'connectionId' FOR UPDATE;
 IF NOT FOUND OR c.provider<>'other' OR c.source_id NOT IN ('avito','sutochno') OR c.metadata->>'cm02SourceId' IS DISTINCT FROM c.source_id THEN RAISE EXCEPTION 'offline_snapshot_scope_mismatch'; END IF;
 IF c.metadata->'liveSyncLease'->>'runId' IS DISTINCT FROM p_run_id::text OR c.metadata->'liveSyncLease'->>'status' IS DISTINCT FROM 'held' THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);
 prior:=c.metadata->'cm02OfflineWriteFence';
 IF prior IS NOT NULL THEN
  IF jsonb_typeof(prior) IS DISTINCT FROM 'object' OR NOT coalesce((prior->>'revision') ~ '^[1-9][0-9]{0,15}$',false) OR (prior->>'revision')::numeric>9007199254740991 OR NOT coalesce((prior->>'scope') ~ '^[a-f0-9]{64}$',false) OR NOT coalesce((prior->>'digest') ~ '^[a-f0-9]{64}$',false) OR coalesce(prior->>'kind','') NOT IN ('initial','incremental') THEN RAISE EXCEPTION 'offline_snapshot_write_fence_invalid'; END IF;
  IF prior->>'scope' IS DISTINCT FROM p_fence->>'scope' OR (p_fence->>'revision')::bigint < (prior->>'revision')::bigint THEN RAISE EXCEPTION 'offline_snapshot_stale'; END IF;
  IF (p_fence->>'revision')::bigint = (prior->>'revision')::bigint AND prior IS DISTINCT FROM p_fence THEN RAISE EXCEPTION 'offline_snapshot_revision_conflict'; END IF;
 END IF;
 UPDATE public.booking_channel_manager_connections AS dst SET metadata=(c.metadata-'lastManualSnapshot')||jsonb_build_object('cm02OfflineWriteFence',p_fence),updated_at=clock_timestamp() WHERE dst.id=c.id RETURNING to_jsonb(dst) INTO result;
 IF result IS NULL OR deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_publish_offline_fence_v1(jsonb,uuid,jsonb) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_publish_offline_fence_v1(jsonb,uuid,jsonb) TO service_role;
-- END OFFLINE REVISION FENCE CAS
-- BEGIN AVITO ACCOUNT QUOTA
-- Provision policy explicitly from verified provider limits; no implicit live quota.
CREATE TABLE public.booking_cm_avito_account_quota_v1(
 account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
 max_calls integer NOT NULL CHECK(max_calls BETWEEN 1 AND 100000),
 window_ms integer NOT NULL CHECK(window_ms BETWEEN 100 AND 86400000),
 window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 used integer NOT NULL DEFAULT 0 CHECK(used>=0),
 enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE public.booking_cm_avito_account_quota_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_cm_avito_account_quota_v1 FROM PUBLIC,anon,authenticated,service_role;
-- Only the narrow reservation RPC writes counters. The owner provisions
-- policy separately; service_role cannot reset a window or refund slots.
GRANT SELECT ON public.booking_cm_avito_account_quota_v1 TO service_role;
CREATE FUNCTION public.booking_cm_take_avito_read_slot_v1(p_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE q public.booking_cm_avito_account_quota_v1%ROWTYPE; t timestamptz; deadline timestamptz;
BEGIN
 SELECT * INTO q FROM public.booking_cm_avito_account_quota_v1 WHERE account_id=p_account_id FOR UPDATE;
 IF NOT FOUND OR NOT q.enabled THEN RAISE EXCEPTION 'avito_quota_policy_unavailable'; END IF;
 t:=clock_timestamp(); deadline:=q.window_started_at+q.window_ms*interval '1 millisecond';
 IF t<q.window_started_at THEN RAISE EXCEPTION 'avito_quota_clock_regression'; END IF;
 IF t>=deadline THEN
  UPDATE public.booking_cm_avito_account_quota_v1 SET window_started_at=t,used=1 WHERE account_id=p_account_id;
  RETURN jsonb_build_object('allowed',true,'retryAfterMs',0);
 END IF;
 IF q.used>=q.max_calls THEN RETURN jsonb_build_object('allowed',false,'retryAfterMs',greatest(1,ceil(extract(epoch FROM deadline-t)*1000)::integer)); END IF;
 UPDATE public.booking_cm_avito_account_quota_v1 SET used=used+1 WHERE account_id=p_account_id;
 RETURN jsonb_build_object('allowed',true,'retryAfterMs',0);
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_take_avito_read_slot_v1(uuid) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_take_avito_read_slot_v1(uuid) TO service_role;
-- Owner-provisioned binding: accounts.id is the existing organization scope.
-- No token is stored in this registry. Only its fingerprint, verified identity,
-- and explicit listing allowlist. No application role may provision/revoke it.
CREATE TABLE public.booking_cm_avito_verified_binding_v1(
 avito_account_id uuid PRIMARY KEY REFERENCES public.dist_ota_accounts(id) ON DELETE CASCADE,
 organization_id uuid NOT NULL UNIQUE REFERENCES public.accounts(id) ON DELETE CASCADE,
 credential_id uuid NOT NULL UNIQUE,
 provider_user_id bigint NOT NULL UNIQUE CHECK(provider_user_id BETWEEN 1 AND 9007199254740991),
 token_sha256 text NOT NULL CHECK(token_sha256 ~ '^[0-9a-f]{64}$'),
 allowed_item_ids bigint[] NOT NULL CHECK(cardinality(allowed_item_ids) BETWEEN 1 AND 500 AND array_position(allowed_item_ids,NULL) IS NULL),
 verified_at timestamptz NOT NULL,
 enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE public.booking_cm_avito_verified_binding_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_cm_avito_verified_binding_v1 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.booking_cm_avito_verified_binding_v1 TO service_role;
CREATE FUNCTION public.booking_cm_get_avito_verified_binding_v1(p_organization_id uuid,p_avito_account_id uuid,p_credential_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE b public.booking_cm_avito_verified_binding_v1%ROWTYPE;
BEGIN
 SELECT v.* INTO b FROM public.booking_cm_avito_verified_binding_v1 v JOIN public.dist_ota_accounts a ON a.id=v.avito_account_id AND a.account_id=v.organization_id JOIN public.dist_distribution_channels c ON c.id=a.channel_id
 WHERE v.organization_id=p_organization_id AND v.avito_account_id=p_avito_account_id AND v.credential_id=p_credential_id AND v.enabled AND v.verified_at<=clock_timestamp() AND a.status='active' AND c.code='avito' AND c.status='active' AND a.external_id=v.provider_user_id::text;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM unnest(b.allowed_item_ids) i WHERE i<1 OR i>9007199254740991) THEN RAISE EXCEPTION 'avito_verified_binding_unavailable'; END IF;
 RETURN jsonb_build_object('organizationId',b.organization_id,'avitoAccountId',b.avito_account_id,'credentialId',b.credential_id,'providerUserId',b.provider_user_id,'tokenSha256',b.token_sha256,'allowedItemIds',to_jsonb(b.allowed_item_ids));
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_get_avito_verified_binding_v1(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_get_avito_verified_binding_v1(uuid,uuid,uuid) TO service_role;
CREATE FUNCTION public.booking_cm_take_avito_verified_slot_v1(p_organization_id uuid,p_avito_account_id uuid,p_credential_id uuid,p_token_sha256 text,p_item_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE b jsonb;
BEGIN
 -- Acquire row locks before checking the binding, so a revocation or account
 -- reassignment cannot race the reservation inside this transaction.
 PERFORM 1 FROM public.booking_cm_avito_verified_binding_v1 v JOIN public.dist_ota_accounts a ON a.id=v.avito_account_id JOIN public.dist_distribution_channels c ON c.id=a.channel_id WHERE v.organization_id=p_organization_id AND v.avito_account_id=p_avito_account_id AND v.credential_id=p_credential_id FOR SHARE OF v,a,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'avito_verified_binding_unavailable'; END IF;
 b:=public.booking_cm_get_avito_verified_binding_v1(p_organization_id,p_avito_account_id,p_credential_id);
 IF b->>'tokenSha256' IS DISTINCT FROM p_token_sha256 OR (p_item_id IS NOT NULL AND NOT (b->'allowedItemIds' @> jsonb_build_array(p_item_id))) THEN RAISE EXCEPTION 'avito_verified_binding_unavailable'; END IF;
 RETURN public.booking_cm_take_avito_read_slot_v1(p_organization_id)||jsonb_build_object('binding',b);
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_take_avito_verified_slot_v1(uuid,uuid,uuid,text,bigint) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_take_avito_verified_slot_v1(uuid,uuid,uuid,text,bigint) TO service_role;
-- Lock authorization separately from the already committed quota slot.
CREATE FUNCTION public.booking_cm_lock_avito_dispatch_binding_v1(p_organization_id uuid,p_avito_account_id uuid,p_credential_id uuid,p_token_sha256 text,p_item_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE b jsonb;
BEGIN
 PERFORM 1 FROM public.booking_cm_avito_verified_binding_v1 v JOIN public.dist_ota_accounts a ON a.id=v.avito_account_id JOIN public.dist_distribution_channels c ON c.id=a.channel_id WHERE v.organization_id=p_organization_id AND v.avito_account_id=p_avito_account_id AND v.credential_id=p_credential_id FOR SHARE OF v,a,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'avito_verified_binding_unavailable'; END IF;
 b:=public.booking_cm_get_avito_verified_binding_v1(p_organization_id,p_avito_account_id,p_credential_id);
 IF b->>'tokenSha256' IS DISTINCT FROM p_token_sha256 OR (p_item_id IS NOT NULL AND NOT (b->'allowedItemIds' @> jsonb_build_array(p_item_id))) THEN RAISE EXCEPTION 'avito_verified_binding_unavailable'; END IF;
 RETURN b;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_lock_avito_dispatch_binding_v1(uuid,uuid,uuid,text,bigint) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_lock_avito_dispatch_binding_v1(uuid,uuid,uuid,text,bigint) TO service_role;
-- Independently pinned installation identity. No credentials or quota policy
-- are provisioned by this migration. service_role cannot modify this row.
CREATE TABLE public.booking_cm_avito_db_identity_v1(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),instance_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid());
INSERT INTO public.booking_cm_avito_db_identity_v1(singleton) VALUES(true);
ALTER TABLE public.booking_cm_avito_db_identity_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_cm_avito_db_identity_v1 FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;
CREATE FUNCTION public.booking_cm_avito_db_identity_read_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('systemIdentifier',s.system_identifier::text,'databaseOid',d.oid::text,'instanceId',i.instance_id::text)
 FROM pg_catalog.pg_control_system() s CROSS JOIN public.booking_cm_avito_db_identity_v1 i JOIN pg_catalog.pg_database d ON d.datname=pg_catalog.current_database() WHERE i.singleton;
$$;
REVOKE ALL ON FUNCTION public.booking_cm_avito_db_identity_read_v1() FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_avito_db_identity_read_v1() TO service_role;
-- END AVITO ACCOUNT QUOTA
-- BEGIN LIVE IMPORT ROW FENCE
-- All mutations of OTA imported entities must hold a transaction-local lease.
-- Never trust a historical import_run_id stored on a row as authorization.
CREATE FUNCTION public.booking_cm_entity_scope_v1(p_connection uuid,p_provider text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE scope jsonb;
BEGIN
 SELECT jsonb_build_object('connectionId',c.id,'ownerSetupId',c.owner_setup_id,'propertySetupId',c.property_setup_id,'propertyId',p.id,'accountId',p.account_id) INTO scope
 FROM public.booking_channel_manager_connections c JOIN public.booking_property_setup_profiles s ON s.id=c.property_setup_id AND s.owner_setup_id=c.owner_setup_id JOIN public.properties p ON p.id::text=s.property_id
 WHERE c.id=p_connection AND c.provider=p_provider AND (c.metadata->>'accountId' IS NULL OR c.metadata->>'accountId'=p.account_id::text) FOR SHARE OF c,s,p;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 RETURN scope;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_entity_scope_v1(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_entity_scope_v1(uuid,text) TO service_role;
CREATE FUNCTION public.booking_cm_guard_live_import_row_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE scope jsonb; token uuid; conn uuid; provider_name text; kind text; deadline timestamptz; lock_key text;
BEGIN
 IF TG_OP='DELETE' THEN conn:=OLD.connection_id;provider_name:=OLD.provider;
 ELSE conn:=NEW.connection_id;provider_name:=NEW.provider; END IF;
 IF TG_OP='UPDATE' AND (OLD.connection_id IS DISTINCT FROM NEW.connection_id OR OLD.provider IS DISTINCT FROM NEW.provider) THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 IF nullif(current_setting('app.lease_token',true),'') IS NULL OR current_setting('app.lease_owner',true) IS DISTINCT FROM current_setting('app.lease_token',true) OR current_setting('app.lease_connection',true) IS DISTINCT FROM conn::text THEN RAISE EXCEPTION 'channel_import_lease_required'; END IF;
 token:=current_setting('app.lease_token',true)::uuid;kind:=current_setting('app.lease_kind',true);
 scope:=public.booking_cm_entity_scope_v1(conn,provider_name);
 IF kind='live' THEN
   PERFORM public.booking_cm_assert_record_lease_v1(scope,token);
 ELSIF kind='manual' THEN
   IF (TG_TABLE_NAME='booking_channel_calendar_snapshots' OR TG_OP<>'UPDATE') AND EXISTS(SELECT 1 FROM public.booking_channel_manager_connections c WHERE c.id=conn AND c.source_id IN ('sutochno','avito') AND (c.metadata?'cm02OfflineWriteFence' OR c.metadata?'cm02OfflineInitial')) THEN RAISE EXCEPTION 'offline_snapshot_authority_required'; END IF;
   IF EXISTS(SELECT 1 FROM public.booking_channel_import_runs WHERE id=token AND status='running' AND import_type IN ('initial_sync','incremental_sync','reconciliation_recovery')) THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
   lock_key:='channel-import:'||encode(sha256(convert_to(replace(jsonb_build_array(scope->>'accountId',scope->>'propertyId')::text,', ',','),'UTF8')),'hex');
   SELECT expires_at INTO deadline FROM public.booking_ops_alert_run_locks WHERE lock_scope=lock_key AND owner_id=token FOR UPDATE;
   IF NOT FOUND OR deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 ELSE RAISE EXCEPTION 'channel_import_lease_required'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_guard_live_import_row_v1() FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_guard_live_import_row_v1() TO service_role;
CREATE TRIGGER booking_cm_import_row_lease_before_v1 BEFORE INSERT OR UPDATE OR DELETE ON public.booking_channel_imported_objects FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_live_import_row_v1();
CREATE TRIGGER booking_cm_import_row_lease_after_v1 AFTER INSERT OR UPDATE OR DELETE ON public.booking_channel_imported_objects FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_live_import_row_v1();
CREATE TRIGGER booking_cm_import_row_lease_before_v1 BEFORE INSERT OR UPDATE OR DELETE ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_live_import_row_v1();
CREATE TRIGGER booking_cm_import_row_lease_after_v1 AFTER INSERT OR UPDATE OR DELETE ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_live_import_row_v1();
CREATE TRIGGER booking_cm_import_row_lease_before_v1 BEFORE INSERT OR UPDATE OR DELETE ON public.booking_channel_calendar_snapshots FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_live_import_row_v1();
CREATE TRIGGER booking_cm_import_row_lease_after_v1 AFTER INSERT OR UPDATE OR DELETE ON public.booking_channel_calendar_snapshots FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_live_import_row_v1();

-- A single guarded mutation boundary for manual and live imported entities.
-- Manual operations reserve a short property lease inside this transaction;
-- live operations must present the already-held run token, never reacquire it.
CREATE FUNCTION public.booking_cm_mutate_import_entities_v1(p_scope jsonb,p_run_id uuid,p_entity text,p_action text,p_values jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE c public.booking_channel_manager_connections%ROWTYPE; scope jsonb; token uuid; mode text; run_kind text; run_meta jsonb; lock_key text; deadline timestamptz;
 row_value jsonb; allowed text[]; conflict_columns text; cols text; assignments text; affected int; total int:=0;
 old_token text:=current_setting('app.lease_token',true);old_owner text:=current_setting('app.lease_owner',true);old_conn text:=current_setting('app.lease_connection',true);old_kind text:=current_setting('app.lease_kind',true);
BEGIN
 IF p_entity IS NULL OR p_action IS NULL OR p_entity NOT IN ('booking_channel_imported_objects','booking_channel_imported_bookings','booking_channel_calendar_snapshots') OR p_action NOT IN ('upsert','update','delete') OR jsonb_typeof(p_values) IS DISTINCT FROM 'array' OR jsonb_array_length(p_values)>500 OR pg_column_size(p_values)>1048576 THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
 SELECT * INTO c FROM public.booking_channel_manager_connections WHERE id::text=p_scope->>'connectionId' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 scope:=public.booking_cm_entity_scope_v1(c.id,c.provider);
 IF p_scope->>'ownerSetupId' IS DISTINCT FROM scope->>'ownerSetupId' OR p_scope->>'propertySetupId' IS DISTINCT FROM scope->>'propertySetupId' OR p_scope->>'propertyId' IS DISTINCT FROM scope->>'propertyId' OR (p_scope->>'accountId' IS NOT NULL AND p_scope->>'accountId' IS DISTINCT FROM scope->>'accountId') THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 IF p_run_id IS NOT NULL THEN
  SELECT import_type,metadata INTO run_kind,run_meta FROM public.booking_channel_import_runs WHERE id=p_run_id AND connection_id=c.id AND provider=c.provider AND status='running' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_run_lost'; END IF;
 END IF;
 IF run_kind IN ('initial_sync','incremental_sync','reconciliation_recovery') OR (run_kind='manual_snapshot' AND run_meta->>'manualBookingCreate'='true') THEN
  mode:='live';token:=p_run_id;deadline:=public.booking_cm_assert_record_lease_v1(scope,token);
 ELSE
  IF c.source_id IN ('sutochno','avito') AND (c.metadata?'cm02OfflineWriteFence' OR c.metadata?'cm02OfflineInitial') AND (p_entity='booking_channel_calendar_snapshots' OR p_action<>'update') THEN RAISE EXCEPTION 'offline_snapshot_authority_required'; END IF;
  mode:='manual';token:=gen_random_uuid();lock_key:='channel-import:'||encode(sha256(convert_to(replace(jsonb_build_array(scope->>'accountId',scope->>'propertyId')::text,', ',','),'UTF8')),'hex');
  IF EXISTS(SELECT 1 FROM public.booking_channel_import_runs WHERE connection_id=c.id AND status='running' AND import_type IN ('initial_sync','incremental_sync','reconciliation_recovery')) THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
  INSERT INTO public.booking_ops_alert_run_locks(lock_scope,owner_id,acquired_at,expires_at) VALUES(lock_key,token,clock_timestamp(),clock_timestamp()+interval '60 seconds') ON CONFLICT(lock_scope) DO UPDATE SET owner_id=excluded.owner_id,acquired_at=excluded.acquired_at,expires_at=excluded.expires_at WHERE booking_ops_alert_run_locks.expires_at<=clock_timestamp();
  SELECT expires_at INTO deadline FROM public.booking_ops_alert_run_locks WHERE lock_scope=lock_key AND owner_id=token FOR UPDATE;
  IF NOT FOUND OR deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 END IF;
 PERFORM set_config('app.lease_token',token::text,true);PERFORM set_config('app.lease_owner',token::text,true);PERFORM set_config('app.lease_connection',c.id::text,true);PERFORM set_config('app.lease_kind',mode,true);
 IF p_entity='booking_channel_imported_objects' THEN
  allowed:=ARRAY['id','connection_id','import_run_id','provider','external_object_id','external_listing_id','matched_property_setup_id','matched_property_id','match_status','title','city','safe_address_summary','capacity','status','raw_snapshot','created_at','updated_at'];conflict_columns:='connection_id,external_object_id';
 ELSIF p_entity='booking_channel_imported_bookings' THEN
  allowed:=ARRAY['id','connection_id','import_run_id','provider','external_booking_id','external_object_id','matched_booking_id','matched_property_setup_id','match_status','guest_safe_name','guest_contact_ref','checkin_date','checkout_date','guest_count','status','external_revision','snapshot_revision','contact_revision','raw_snapshot','created_at','updated_at'];conflict_columns:='connection_id,external_booking_id';
 ELSE
  allowed:=ARRAY['id','connection_id','import_run_id','provider','external_object_id','date','availability_status','min_stay','price_amount','currency','raw_snapshot','created_at','updated_at'];conflict_columns:='connection_id,external_object_id,date';
 END IF;
 FOR row_value IN SELECT value FROM jsonb_array_elements(p_values) LOOP
  IF run_meta->>'manualBookingCreate'='true' AND (p_entity<>'booking_channel_imported_bookings' OR p_action<>'update' OR row_value->>'id' IS DISTINCT FROM run_meta->>'importedBookingId') THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
  IF jsonb_typeof(row_value) IS DISTINCT FROM 'object' OR nullif(row_value->>'id','') IS NULL OR EXISTS(SELECT 1 FROM jsonb_object_keys(row_value) k WHERE NOT(k=ANY(allowed))) THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
  IF p_action<>'delete' THEN
   IF row_value->>'matched_booking_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.booking_ops_records o WHERE o.id::text=row_value->>'matched_booking_id' AND o.account_id::text=scope->>'accountId' AND o.property_id::text=scope->>'propertyId') THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
   IF row_value->>'matched_property_setup_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.booking_property_setup_profiles ps JOIN public.properties pp ON pp.id::text=ps.property_id WHERE ps.id::text=row_value->>'matched_property_setup_id' AND ps.owner_setup_id=c.owner_setup_id AND pp.account_id::text=scope->>'accountId' AND (row_value->>'matched_property_id' IS NULL OR pp.id::text=row_value->>'matched_property_id')) THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
   IF row_value->>'matched_property_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.properties pp WHERE pp.id::text=row_value->>'matched_property_id' AND pp.account_id::text=scope->>'accountId') THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
  END IF;
  IF p_action='upsert' THEN
   IF row_value->>'connection_id' IS DISTINCT FROM c.id::text OR row_value->>'provider' IS DISTINCT FROM c.provider OR row_value->>'import_run_id' IS DISTINCT FROM p_run_id::text THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
   SELECT string_agg(format('%I',k),',' ORDER BY k) INTO cols FROM jsonb_object_keys(row_value) k;
   SELECT string_agg(format('%I=excluded.%I',k,k),',' ORDER BY k) INTO assignments FROM jsonb_object_keys(row_value) k WHERE NOT(k=ANY(ARRAY['id','connection_id','provider','created_at','external_booking_id','external_object_id','date','matched_booking_id','matched_property_setup_id','matched_property_id','match_status']));
   IF assignments IS NULL THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
   EXECUTE format('INSERT INTO public.%I(%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I,$1) ON CONFLICT(%s) DO UPDATE SET %s',p_entity,cols,cols,p_entity,conflict_columns,assignments) USING row_value;
  ELSIF p_action='update' THEN
   IF EXISTS(SELECT 1 FROM jsonb_object_keys(row_value) k WHERE NOT(k=ANY(ARRAY['id','import_run_id','match_status','matched_booking_id','matched_property_setup_id','matched_property_id','updated_at']))) OR (row_value?'import_run_id' AND row_value->>'import_run_id' IS DISTINCT FROM p_run_id::text) THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
   SELECT string_agg(format('%I=src.%I',k,k),',' ORDER BY k) INTO assignments FROM jsonb_object_keys(row_value) k WHERE k<>'id';
   IF assignments IS NULL THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
   EXECUTE format('UPDATE public.%I dst SET %s FROM jsonb_populate_record(NULL::public.%I,$1) src WHERE dst.id=src.id AND dst.connection_id=$2 AND dst.provider=$3',p_entity,assignments,p_entity) USING row_value,c.id,c.provider;
  ELSE
   IF row_value-ARRAY['id']<>'{}'::jsonb THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
   EXECUTE format('DELETE FROM public.%I WHERE id=$1 AND connection_id=$2 AND provider=$3',p_entity) USING (row_value->>'id')::uuid,c.id,c.provider;
  END IF;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION 'channel_import_mutation_scope_lost'; END IF;
  total:=total+affected;
 END LOOP;
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 IF mode='manual' THEN DELETE FROM public.booking_ops_alert_run_locks WHERE lock_scope=lock_key AND owner_id=token; END IF;
 PERFORM set_config('app.lease_token',coalesce(old_token,''),true);PERFORM set_config('app.lease_owner',coalesce(old_owner,''),true);PERFORM set_config('app.lease_connection',coalesce(old_conn,''),true);PERFORM set_config('app.lease_kind',coalesce(old_kind,''),true);
 RETURN total;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_mutate_import_entities_v1(jsonb,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_mutate_import_entities_v1(jsonb,uuid,text,text,jsonb) TO service_role;
REVOKE TRUNCATE ON public.booking_channel_imported_objects,public.booking_channel_imported_bookings,public.booking_channel_calendar_snapshots FROM PUBLIC,anon,authenticated,service_role;
-- BEGIN MANUAL BOOKING CREATE LEASE
-- Acquire before calling shared intake. Each subsequent fenced SQL RPC checks
-- this same held run and sets its own transaction-local context; a GUC cannot
-- be carried across independent PostgREST transactions.
CREATE FUNCTION public.booking_cm_begin_manual_booking_v1(p_scope jsonb,p_imported_id uuid,p_token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE c public.booking_channel_manager_connections%ROWTYPE; scope jsonb; lock_key text; deadline timestamptz;
BEGIN
 IF p_imported_id IS NULL OR p_token IS NULL THEN RAISE EXCEPTION 'channel_import_scope_invalid'; END IF;
 SELECT * INTO c FROM public.booking_channel_manager_connections WHERE id::text=p_scope->>'connectionId' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 scope:=public.booking_cm_entity_scope_v1(c.id,c.provider);
 IF scope IS DISTINCT FROM p_scope THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 PERFORM 1 FROM public.booking_channel_imported_bookings WHERE id=p_imported_id AND connection_id=c.id AND provider=c.provider FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM public.booking_channel_import_runs WHERE connection_id=c.id AND status='running' AND import_type IN ('initial_sync','incremental_sync','reconciliation_recovery')) THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 lock_key:='channel-import:'||encode(sha256(convert_to(replace(jsonb_build_array(scope->>'accountId',scope->>'propertyId')::text,', ',','),'UTF8')),'hex');
 INSERT INTO public.booking_ops_alert_run_locks(lock_scope,owner_id,acquired_at,expires_at) VALUES(lock_key,p_token,clock_timestamp(),clock_timestamp()+interval '900 seconds') ON CONFLICT(lock_scope) DO UPDATE SET owner_id=excluded.owner_id,acquired_at=excluded.acquired_at,expires_at=excluded.expires_at WHERE booking_ops_alert_run_locks.expires_at<=clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 INSERT INTO public.booking_channel_import_runs(id,connection_id,provider,status,import_type,metadata) VALUES(p_token,c.id,c.provider,'running','manual_snapshot',jsonb_build_object('manualBookingCreate',true,'importedBookingId',p_imported_id));
 deadline:=public.booking_cm_assert_record_lease_v1(scope,p_token);
 PERFORM set_config('app.lease_token',p_token::text,true);PERFORM set_config('app.lease_owner',p_token::text,true);PERFORM set_config('app.lease_connection',c.id::text,true);PERFORM set_config('app.lease_kind','live',true);
 RETURN deadline>clock_timestamp();
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_begin_manual_booking_v1(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_begin_manual_booking_v1(jsonb,uuid,uuid) TO service_role;
CREATE FUNCTION public.booking_cm_end_manual_booking_v1(p_scope jsonb,p_token uuid,p_success boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE lock_key text;
BEGIN
 IF p_success IS NULL THEN RAISE EXCEPTION 'channel_import_mutation_invalid'; END IF;
 IF p_success THEN PERFORM public.booking_cm_assert_record_lease_v1(p_scope,p_token); END IF;
 UPDATE public.booking_channel_import_runs SET status=CASE WHEN p_success THEN 'completed' ELSE 'failed' END WHERE id=p_token AND connection_id::text=p_scope->>'connectionId' AND status='running' AND import_type='manual_snapshot' AND metadata->>'manualBookingCreate'='true';
 IF NOT FOUND THEN RETURN false; END IF;
 lock_key:='channel-import:'||encode(sha256(convert_to(replace(jsonb_build_array(p_scope->>'accountId',p_scope->>'propertyId')::text,', ',','),'UTF8')),'hex');
 DELETE FROM public.booking_ops_alert_run_locks WHERE lock_scope=lock_key AND owner_id=p_token;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_end_manual_booking_v1(jsonb,uuid,boolean) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_end_manual_booking_v1(jsonb,uuid,boolean) TO service_role;
-- END MANUAL BOOKING CREATE LEASE

-- Protect every Avito calendar writer, including a repeated initial snapshot.
CREATE FUNCTION public.booking_cm_avito_accepted_occupancy_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.booking_channel_calendar_snapshots%ROWTYPE; busy boolean; base text; prior jsonb; incoming jsonb; projecting boolean:=coalesce(current_setting('app.avito_occupancy_projection',true),'')='true';
BEGIN
 IF TG_OP='DELETE' THEN r:=OLD; ELSE r:=NEW; END IF;
 -- The first normalized Avito import can legitimately omit sourceRevision.
 -- Its exact lease-protected projection must still persist provenance before
 -- the final connection marker is published in the same transaction.
 IF NOT EXISTS(SELECT 1 FROM public.booking_channel_manager_connections c WHERE c.id=r.connection_id AND c.provider=r.provider AND c.source_id='avito' AND (c.metadata?'cm02OfflineWriteFence' OR c.metadata?'cm02OfflineInitial' OR (projecting AND c.metadata->>'cm02SourceId'='avito' AND r.external_object_id='avito:'||(c.metadata->>'cm02ExternalObjectId')))) THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
 busy:=EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings b WHERE b.connection_id=r.connection_id AND b.provider=r.provider AND b.external_object_id=r.external_object_id AND b.status IN ('confirmed','modified') AND b.checkin_date<=r.date AND b.checkout_date>r.date);
 IF TG_OP='DELETE' THEN IF busy THEN RAISE EXCEPTION 'accepted_booking_occupancy_required'; END IF; RETURN OLD; END IF;
 incoming:=coalesce(NEW.raw_snapshot,'{}'::jsonb);
 IF TG_OP='UPDATE' THEN prior:=coalesce(OLD.raw_snapshot,'{}'::jsonb); ELSE prior:=incoming; END IF;
 -- A provider calendar observation is distinct from a price-only row or
 -- an occupancy projection. Never infer provider availability from our own booked flag.
 IF projecting THEN
   IF TG_OP='UPDATE' THEN
     IF prior?'accepted_booking_base_status' THEN base:=prior->>'accepted_booking_base_status';
     ELSIF prior='{"accepted_booking_occupancy":true}'::jsonb THEN base:=NULL;
     ELSE base:=OLD.availability_status; END IF;
   ELSE base:=NULL; END IF;
 ELSIF incoming->>'snapshot_kind'='calendar' THEN
   base:=incoming->>'availability_status';
 ELSIF incoming->>'snapshot_kind'='pricing' THEN
   IF prior?'accepted_booking_base_status' THEN base:=prior->>'accepted_booking_base_status';
   ELSIF prior='{"accepted_booking_occupancy":true}'::jsonb THEN base:=NULL;
   ELSIF TG_OP='UPDATE' THEN base:=OLD.availability_status;
   ELSE base:=NULL; END IF;
 ELSIF incoming->>'snapshot_kind'='authoritative' THEN
   base:=incoming->'calendar'->>'availability_status';
 ELSIF incoming?'accepted_booking_base_status' THEN base:=incoming->>'accepted_booking_base_status';
 ELSIF incoming='{"accepted_booking_occupancy":true}'::jsonb THEN base:=NULL;
 ELSE base:=NEW.availability_status; END IF;
 IF base IS NOT NULL AND base NOT IN ('available','booked','blocked','unknown') THEN RAISE EXCEPTION 'offline_snapshot_calendar_invalid_rows'; END IF;
 -- Explicit blocked always wins. The overlay marker belongs only to derived occupancy.
 IF base='blocked' OR (NEW.availability_status='blocked' AND (projecting OR incoming->>'snapshot_kind'='pricing')) THEN
   NEW.availability_status:='blocked';NEW.raw_snapshot:=incoming-ARRAY['accepted_booking_occupancy','accepted_booking_base_status'];
 ELSIF busy THEN
   NEW.availability_status:='booked';NEW.raw_snapshot:=(incoming-ARRAY['accepted_booking_occupancy','accepted_booking_base_status'])||jsonb_build_object('accepted_booking_occupancy',true,'accepted_booking_base_status',base);
 ELSE
   -- Pricing-only updates may arrive after a shortening; discard the overlay
   -- but preserve the independent price. Unknown is not advertised as available.
   NEW.availability_status:=coalesce(base,'unknown');NEW.raw_snapshot:=incoming-ARRAY['accepted_booking_occupancy','accepted_booking_base_status'];
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_avito_accepted_occupancy_v1() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.booking_cm_avito_accepted_occupancy_v1() TO service_role;
CREATE TRIGGER zz_booking_cm_avito_accepted_occupancy_v1 BEFORE INSERT OR UPDATE OR DELETE ON public.booking_channel_calendar_snapshots FOR EACH ROW EXECUTE FUNCTION public.booking_cm_avito_accepted_occupancy_v1();
-- Materialize occupied nights from accepted rows, even when both incoming
-- calendar streams omit those dates. Require the exact authoritative import lease.
CREATE FUNCTION public.booking_cm_fill_avito_initial_nights_v1(p_scope jsonb,p_run_id uuid,p_external_object_id text)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' SET app.avito_occupancy_projection='' AS $$
DECLARE c public.booking_channel_manager_connections%ROWTYPE; deadline timestamptz; n integer;
BEGIN
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);
 SELECT * INTO c FROM public.booking_channel_manager_connections WHERE id::text=p_scope->>'connectionId' FOR UPDATE;
 IF NOT FOUND OR c.source_id IS DISTINCT FROM 'avito' OR c.provider IS DISTINCT FROM 'other' OR c.metadata->>'cm02ExternalObjectId' IS DISTINCT FROM p_external_object_id OR NOT EXISTS(SELECT 1 FROM public.booking_channel_import_runs WHERE id=p_run_id AND connection_id=c.id AND import_type IN ('initial_sync','incremental_sync') AND status='running') THEN RAISE EXCEPTION 'channel_import_scope_mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings b WHERE b.connection_id=c.id AND b.provider=c.provider AND b.external_object_id='avito:'||p_external_object_id AND b.status IN ('confirmed','modified') AND (b.checkin_date IS NULL OR b.checkout_date IS NULL OR NOT isfinite(b.checkin_date) OR NOT isfinite(b.checkout_date) OR b.checkout_date<=b.checkin_date)) THEN RAISE EXCEPTION 'offline_snapshot_calendar_limit'; END IF;

 IF EXISTS(SELECT 1 FROM public.booking_channel_calendar_snapshots d WHERE d.connection_id=c.id AND d.external_object_id='avito:'||p_external_object_id AND d.provider IS DISTINCT FROM c.provider) THEN RAISE EXCEPTION 'offline_snapshot_calendar_provider_conflict'; END IF;
 PERFORM set_config('app.avito_occupancy_projection','true',true);
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',c.id::text,true);PERFORM set_config('app.lease_kind','live',true);
 -- Merge all retained stay ranges (including historical ones) and write
 -- only missing or incorrectly open nights. No cumulative-night cap and no
 -- needless row/trigger rewrites for already occupied dates.
 WITH occupied AS (
   SELECT range_agg(daterange(b.checkin_date,b.checkout_date,'[)')) AS spans
   FROM public.booking_channel_imported_bookings b WHERE b.connection_id=c.id AND b.provider=c.provider AND b.external_object_id='avito:'||p_external_object_id AND b.status IN ('confirmed','modified')
 ), nights AS (
   SELECT lower(span)+step AS day FROM occupied o CROSS JOIN LATERAL unnest(o.spans) span CROSS JOIN LATERAL generate_series(0,upper(span)-lower(span)-1) step
 )
 INSERT INTO public.booking_channel_calendar_snapshots AS dst(connection_id,import_run_id,provider,external_object_id,date,availability_status,raw_snapshot,updated_at)
 SELECT c.id,p_run_id,c.provider,'avito:'||p_external_object_id,nights.day,'booked',jsonb_build_object('accepted_booking_occupancy',true),clock_timestamp()
 FROM nights WHERE NOT EXISTS(SELECT 1 FROM public.booking_channel_calendar_snapshots d WHERE d.connection_id=c.id AND d.provider=c.provider AND d.external_object_id='avito:'||p_external_object_id AND d.date=nights.day AND d.availability_status IN ('booked','blocked'))
 ON CONFLICT(connection_id,external_object_id,date) DO UPDATE SET availability_status='booked',import_run_id=excluded.import_run_id,raw_snapshot=dst.raw_snapshot,updated_at=clock_timestamp()
 WHERE dst.provider=excluded.provider AND dst.availability_status NOT IN ('booked','blocked');
 GET DIAGNOSTICS n=ROW_COUNT;
 -- Remove only rows without any independent observation or tariff. Every
 -- retained active stay is considered, even if absent from the incoming batch.
 DELETE FROM public.booking_channel_calendar_snapshots d WHERE d.connection_id=c.id AND d.provider=c.provider AND d.external_object_id='avito:'||p_external_object_id AND d.availability_status='booked'
 AND (d.raw_snapshot-ARRAY['accepted_booking_occupancy','accepted_booking_base_status'])='{}'::jsonb AND d.raw_snapshot->>'accepted_booking_occupancy'='true' AND d.raw_snapshot->>'accepted_booking_base_status' IS NULL
 AND d.price_amount IS NULL AND d.min_stay IS NULL AND d.currency IS NULL
 AND NOT EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings b WHERE b.connection_id=d.connection_id AND b.provider=d.provider AND b.external_object_id=d.external_object_id AND b.status IN ('confirmed','modified') AND b.checkin_date<=d.date AND b.checkout_date>d.date);
 UPDATE public.booking_channel_calendar_snapshots d SET availability_status=coalesce(d.raw_snapshot->>'accepted_booking_base_status','unknown'),import_run_id=p_run_id,updated_at=clock_timestamp()
 WHERE d.connection_id=c.id AND d.provider=c.provider AND d.external_object_id='avito:'||p_external_object_id AND d.availability_status='booked' AND d.raw_snapshot->>'accepted_booking_occupancy'='true'
 AND NOT EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings b WHERE b.connection_id=d.connection_id AND b.provider=d.provider AND b.external_object_id=d.external_object_id AND b.status IN ('confirmed','modified') AND b.checkin_date<=d.date AND b.checkout_date>d.date);

 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF; RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_fill_avito_initial_nights_v1(jsonb,uuid,text) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_fill_avito_initial_nights_v1(jsonb,uuid,text) TO service_role;
-- END LIVE IMPORT ROW FENCE
-- BEGIN FENCED AVAILABILITY AUDIT
CREATE FUNCTION public.booking_cm_persist_availability_check_fenced_v1(p_scope jsonb,p_run_id uuid,p_values jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' SET app.lease_token='' SET app.lease_owner='' SET app.lease_connection='' SET app.lease_kind='' AS $$
DECLARE deadline timestamptz; r public.booking_overbooking_conflict_checks%ROWTYPE; saved uuid;
BEGIN
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);
 PERFORM set_config('app.lease_token',p_run_id::text,true);PERFORM set_config('app.lease_owner',p_run_id::text,true);PERFORM set_config('app.lease_connection',p_scope->>'connectionId',true);PERFORM set_config('app.lease_kind','live',true);
 IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR pg_column_size(p_values)>65536 THEN RAISE EXCEPTION 'channel_import_check_invalid'; END IF;
 r:=jsonb_populate_record(NULL::public.booking_overbooking_conflict_checks,p_values);
 IF r.id IS NULL OR r.account_id IS DISTINCT FROM p_scope->>'accountId'
 OR (r.property_id IS NOT NULL AND r.property_id IS DISTINCT FROM p_scope->>'propertyId')
 OR (r.property_setup_id IS NOT NULL AND r.property_setup_id::text IS DISTINCT FROM p_scope->>'propertySetupId')
 OR r.status NOT IN ('no_conflict','possible_conflict','confirmed_conflict','missing_data','failed')
 THEN RAISE EXCEPTION 'channel_import_check_scope_mismatch'; END IF;
 IF r.booking_id IS NOT NULL THEN
  PERFORM 1 FROM public.booking_ops_records WHERE id=r.booking_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
 END IF;
 INSERT INTO public.booking_overbooking_conflict_checks(id,account_id,property_setup_id,property_id,booking_id,check_type,status,requested_date_from,requested_date_to,conflicts,warnings,blockers,safe_summary)
 VALUES(r.id,r.account_id,r.property_setup_id,r.property_id,r.booking_id,r.check_type,r.status,r.requested_date_from,r.requested_date_to,r.conflicts,r.warnings,r.blockers,r.safe_summary) RETURNING id INTO saved;
 IF r.booking_id IS NOT NULL THEN
  UPDATE public.booking_ops_records SET availability_status=CASE r.status WHEN 'no_conflict' THEN 'held' WHEN 'missing_data' THEN 'missing_data' WHEN 'failed' THEN 'blocked' ELSE 'conflict' END,
  overbooking_risk_status=r.status,availability_summary=jsonb_build_object('status',r.status,'check_id',saved,'blockers',r.blockers),updated_at=clock_timestamp()
  WHERE id=r.booking_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId';
  IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_record_scope_mismatch'; END IF;
 END IF;
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN saved;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_persist_availability_check_fenced_v1(jsonb,uuid,jsonb) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_persist_availability_check_fenced_v1(jsonb,uuid,jsonb) TO service_role;
-- END FENCED AVAILABILITY AUDIT
-- BEGIN AUTHORITATIVE OTA MATCH IDENTITY
CREATE FUNCTION public.booking_cm_assert_import_match_v1(p_scope jsonb,p_imported_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE b public.booking_channel_imported_bookings%ROWTYPE; r public.booking_ops_records%ROWTYPE; src text;
BEGIN
 SELECT * INTO b FROM public.booking_channel_imported_bookings WHERE id=p_imported_id AND connection_id::text=p_scope->>'connectionId' FOR SHARE;
 IF NOT FOUND OR b.matched_booking_id IS NULL OR b.match_status NOT IN ('matched','imported_to_booking_ops') THEN RAISE EXCEPTION 'channel_import_match_identity_mismatch'; END IF;
 IF public.booking_cm_entity_scope_v1(b.connection_id,b.provider) IS DISTINCT FROM p_scope THEN RAISE EXCEPTION 'channel_import_match_identity_mismatch'; END IF;
 SELECT source_id INTO src FROM public.booking_channel_manager_connections WHERE id=b.connection_id;
 SELECT * INTO r FROM public.booking_ops_records WHERE id=b.matched_booking_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId' FOR UPDATE;
 IF NOT FOUND OR r.booking_id IS DISTINCT FROM b.external_booking_id OR coalesce(r.ota_source,'') NOT IN ('channel_manager',src) OR EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings x WHERE x.matched_booking_id=r.id AND x.id<>b.id AND x.match_status IN ('matched','imported_to_booking_ops')) THEN RAISE EXCEPTION 'channel_import_match_identity_mismatch'; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_assert_import_match_v1(jsonb,uuid) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_assert_import_match_v1(jsonb,uuid) TO service_role;
CREATE FUNCTION public.booking_cm_guard_authoritative_match_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE sc jsonb; src text; r public.booking_ops_records%ROWTYPE;
BEGIN
 SELECT source_id INTO src FROM public.booking_channel_manager_connections WHERE id=NEW.connection_id AND provider='other' AND source_id IN ('avito','sutochno') AND (metadata?'cm02OfflineWriteFence' OR metadata?'cm02OfflineInitial');
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.match_status IN ('matched','imported_to_booking_ops') AND OLD.matched_booking_id IS NOT NULL THEN
  IF NEW.matched_booking_id IS DISTINCT FROM OLD.matched_booking_id OR NEW.match_status NOT IN ('matched','imported_to_booking_ops') THEN RAISE EXCEPTION 'channel_import_match_identity_immutable'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.match_status NOT IN ('matched','imported_to_booking_ops') THEN RETURN NEW; END IF;
 -- INSERT ... ON CONFLICT runs BEFORE INSERT even for an existing row.
 -- An existing immutable link may follow new accepted stay dates; a new link
 -- still requires date/source/identity validation. Check exact existing row.
 IF TG_OP='INSERT' AND EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings x WHERE x.id=NEW.id AND x.connection_id=NEW.connection_id AND x.provider=NEW.provider AND x.external_booking_id=NEW.external_booking_id AND x.matched_booking_id=NEW.matched_booking_id AND x.match_status IN ('matched','imported_to_booking_ops')) THEN
   PERFORM public.booking_cm_assert_import_match_v1(public.booking_cm_entity_scope_v1(NEW.connection_id,NEW.provider),NEW.id);
   RETURN NEW;
 END IF;
 sc:=public.booking_cm_entity_scope_v1(NEW.connection_id,NEW.provider);
 SELECT * INTO r FROM public.booking_ops_records WHERE id=NEW.matched_booking_id AND account_id::text=sc->>'accountId' AND property_id::text=sc->>'propertyId' FOR UPDATE;
 IF NOT FOUND OR r.booking_id IS DISTINCT FROM NEW.external_booking_id OR coalesce(r.ota_source,'') NOT IN ('channel_manager',src) OR NEW.checkin_date IS NULL OR NEW.checkout_date IS NULL OR (r.check_in_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM NEW.checkin_date OR (r.check_out_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM NEW.checkout_date OR EXISTS(SELECT 1 FROM public.booking_channel_imported_bookings x WHERE x.matched_booking_id=r.id AND x.id<>NEW.id AND x.match_status IN ('matched','imported_to_booking_ops')) THEN RAISE EXCEPTION 'channel_import_match_identity_mismatch'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_guard_authoritative_match_v1() FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_guard_authoritative_match_v1() TO service_role;
CREATE TRIGGER booking_cm_authoritative_match_v1 BEFORE INSERT OR UPDATE OF matched_booking_id,match_status ON public.booking_channel_imported_bookings FOR EACH ROW EXECUTE FUNCTION public.booking_cm_guard_authoritative_match_v1();
-- END AUTHORITATIVE OTA MATCH IDENTITY
-- BEGIN SUTOCHNO OPERATIONAL REVISION PROJECTION
-- Record the exact ACCEPTED source watermarks on the real Booking Ops record.
-- Per-connection lineage avoids comparing revisions issued by different OTAs.
CREATE FUNCTION public.booking_cm_project_import_revisions_v1(p_scope jsonb,p_run_id uuid,p_imported_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE b public.booking_channel_imported_bookings%ROWTYPE; r public.booking_ops_records%ROWTYPE; prior jsonb; projected jsonb; lineage jsonb; deadline timestamptz; conn text;
BEGIN
 deadline:=public.booking_cm_assert_record_lease_v1(p_scope,p_run_id);conn:=p_scope->>'connectionId';
 IF NOT EXISTS(SELECT 1 FROM public.booking_channel_manager_connections c WHERE c.id::text=conn AND c.provider='other' AND c.source_id IN ('sutochno','avito')) THEN RAISE EXCEPTION 'channel_import_revision_scope_mismatch'; END IF;
 SELECT * INTO b FROM public.booking_channel_imported_bookings WHERE id=p_imported_id AND connection_id::text=conn AND provider='other' AND match_status IN ('matched','imported_to_booking_ops') FOR SHARE;
 IF NOT FOUND OR b.matched_booking_id IS NULL THEN RAISE EXCEPTION 'channel_import_revision_scope_mismatch'; END IF;
 PERFORM public.booking_cm_assert_import_match_v1(p_scope,p_imported_id);
 SELECT * INTO r FROM public.booking_ops_records WHERE id=b.matched_booking_id AND account_id::text=p_scope->>'accountId' AND property_id::text=p_scope->>'propertyId' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'channel_import_revision_scope_mismatch'; END IF;
 lineage:=coalesce(r.reservation_metadata->'channelRevisions','{}'::jsonb);
 IF jsonb_typeof(lineage) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'channel_import_revision_lineage_invalid'; END IF;
 prior:=lineage->conn;
 IF prior IS NOT NULL AND (jsonb_typeof(prior) IS DISTINCT FROM 'object' OR prior->>'external_booking_id' IS DISTINCT FROM b.external_booking_id OR (prior->>'booking_revision' IS NOT NULL AND (b.external_revision IS NULL OR b.external_revision<(prior->>'booking_revision')::bigint)) OR (prior->>'contact_revision' IS NOT NULL AND (b.contact_revision IS NULL OR b.contact_revision<(prior->>'contact_revision')::bigint))) THEN RAISE EXCEPTION 'channel_import_revision_lineage_conflict'; END IF;
 projected:=jsonb_build_object('external_booking_id',b.external_booking_id,'booking_revision',b.external_revision,'contact_revision',b.contact_revision,'snapshot_revision',b.snapshot_revision,'snapshot_absence_revision',b.snapshot_absence_revision,'contact_ref',b.guest_contact_ref);
 IF prior IS DISTINCT FROM projected THEN
  UPDATE public.booking_ops_records SET reservation_metadata=jsonb_set(reservation_metadata,ARRAY['channelRevisions'],lineage||jsonb_build_object(conn,projected),true),updated_at=clock_timestamp() WHERE id=r.id;
 END IF;
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'channel_import_lease_lost'; END IF;
 RETURN projected;
END $$;
REVOKE ALL ON FUNCTION public.booking_cm_project_import_revisions_v1(jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_cm_project_import_revisions_v1(jsonb,uuid,uuid) TO service_role;
-- END SUTOCHNO OPERATIONAL REVISION PROJECTION
-- BEGIN PHYSICAL LIFECYCLE SERIALIZATION
CREATE FUNCTION public.booking_ops_physical_status_guard_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF (NEW.normalized_status='cancelled' AND (OLD.normalized_status IN ('checked_in','checked_out') OR EXISTS(SELECT 1 FROM public.booking_lifecycle_gates g WHERE g.booking_id=OLD.id::text AND g.gate_key IN ('guest_checked_in','guest_checked_out') AND g.status='completed'))) OR (NEW.normalized_status='checked_in' AND OLD.normalized_status IN ('cancelled','checked_out')) THEN RAISE EXCEPTION 'physical_lifecycle_operator_review_required'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_ops_physical_status_guard_v1() FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_ops_physical_status_guard_v1() TO service_role;
CREATE TRIGGER booking_ops_physical_status_guard_v1 BEFORE UPDATE OF normalized_status ON public.booking_ops_records FOR EACH ROW EXECUTE FUNCTION public.booking_ops_physical_status_guard_v1();
CREATE FUNCTION public.booking_ops_checkin_gate_transition_v1()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET lock_timeout='5s' AS $$
DECLARE r public.booking_ops_records%ROWTYPE;
BEGIN
 IF NEW.gate_key<>'guest_checked_in' OR NEW.status<>'completed' THEN RETURN NEW; END IF;
 -- A completed gate and canonical physical status commit together. The same row
 -- is locked by cancellation, so either order fails closed on the losing action.
 SELECT * INTO r FROM public.booking_ops_records WHERE id::text=NEW.booking_id FOR UPDATE;
 IF NOT FOUND OR r.account_id IS NULL OR r.property_id IS NULL OR r.normalized_status IN ('cancelled','checked_out') THEN RAISE EXCEPTION 'physical_lifecycle_operator_review_required'; END IF;
 IF r.normalized_status<>'checked_in' THEN UPDATE public.booking_ops_records SET normalized_status='checked_in',updated_at=clock_timestamp() WHERE id=r.id; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.booking_ops_checkin_gate_transition_v1() FROM PUBLIC,anon,authenticated,asi_comm_dispatch_executor;
GRANT EXECUTE ON FUNCTION public.booking_ops_checkin_gate_transition_v1() TO service_role;
CREATE TRIGGER booking_ops_checkin_gate_transition_v1 BEFORE INSERT OR UPDATE OF status ON public.booking_lifecycle_gates FOR EACH ROW EXECUTE FUNCTION public.booking_ops_checkin_gate_transition_v1();
-- END PHYSICAL LIFECYCLE SERIALIZATION
-- BEGIN UNIFIED MERCHANT BINDING
ALTER TABLE public.ru_asi_subscription_orders ADD COLUMN provider_merchant_ref text;
CREATE TRIGGER ru_asi_merchant_immutable_v1 BEFORE UPDATE OF provider_merchant_ref ON public.ru_asi_subscription_orders FOR EACH ROW EXECUTE FUNCTION public.booking_payment_merchant_immutable_v1();
-- No guessed backfill: null historical merchant evidence remains quarantined
-- for operator reconciliation, including already provider-bound orders.
DROP FUNCTION public.ru_asi_prepare_unified_order(uuid,text[],bigint,integer);
DROP FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text);
DROP FUNCTION public.ru_asi_bind_unified_order_payment(uuid,uuid,text,bigint,text);
CREATE FUNCTION public.ru_asi_prepare_unified_order(
 p_account_id uuid,p_property_ids text[],p_amount_minor bigint,p_period_days integer,p_merchant_ref text
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ids text[]; existing public.ru_asi_subscription_orders%ROWTYPE; order_id uuid;
BEGIN
 IF p_merchant_ref IS NOT NULL AND (length(btrim(p_merchant_ref)) NOT BETWEEN 1 AND 128 OR p_merchant_ref<>btrim(p_merchant_ref)) THEN RETURN NULL; END IF;
 IF p_amount_minor IS NULL OR p_amount_minor NOT BETWEEN 1 AND 9007199254740991
 OR p_period_days IS NULL OR p_period_days NOT BETWEEN 1 AND 366
 OR p_property_ids IS NULL OR cardinality(p_property_ids) NOT BETWEEN 1 AND 100
 OR array_position(p_property_ids,NULL) IS NOT NULL THEN RETURN NULL; END IF;
 SELECT array_agg(DISTINCT x ORDER BY x) INTO ids FROM unnest(p_property_ids) x;
 IF cardinality(ids)<>cardinality(p_property_ids) THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.accounts WHERE id=p_account_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF EXISTS (SELECT 1 FROM unnest(ids) x WHERE NOT EXISTS (
   SELECT 1 FROM public.properties p JOIN public.ru_commercial_pilot_lifecycle l
    ON l.account_id=p.account_id AND l.property_id=p.id::text
   WHERE p.id::text=x AND p.account_id=p_account_id
    AND l.status IN ('report_ready','continued') AND l.report_json IS NOT NULL
    AND l.report_json->>'accountId'=p_account_id::text AND l.report_json->>'propertyId'=x
 )) THEN RETURN NULL; END IF;
 -- No mixed active coverage: renewing the agreed portfolio is supported;
 -- changing the covered portfolio requires a separate business decision.
 IF EXISTS (SELECT 1 FROM public.ru_asi_subscription_orders o
   WHERE o.account_id=p_account_id AND o.status='paid' AND o.ends_at>now()
   AND NOT (o.property_ids @> ids AND o.property_ids <@ ids)) THEN RETURN NULL; END IF;
 SELECT * INTO existing FROM public.ru_asi_subscription_orders
 WHERE account_id=p_account_id AND status='pending' ORDER BY starts_at DESC LIMIT 1;
 IF FOUND THEN
   IF existing.property_ids @> ids AND existing.property_ids <@ ids
     AND existing.amount_minor=p_amount_minor AND existing.period_days=p_period_days
     AND existing.provider_payment_id IS NULL AND existing.provider_merchant_ref IS NOT DISTINCT FROM p_merchant_ref THEN RETURN existing.id; END IF;
   RETURN NULL;
 END IF;
 INSERT INTO public.ru_asi_subscription_orders(account_id,property_ids,amount_minor,period_days,starts_at,ends_at,provider_merchant_ref)
 VALUES(p_account_id,ids,p_amount_minor,p_period_days,now(),now()+interval '1 hour' * (p_period_days*24),p_merchant_ref)
 RETURNING id INTO order_id;
 RETURN order_id;
END $$;
REVOKE ALL ON FUNCTION public.ru_asi_prepare_unified_order(uuid,text[],bigint,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_prepare_unified_order(uuid,text[],bigint,integer,text) TO service_role;

-- New orders start at verified settlement, not at clicking "prepare".
-- Serialize by account before locking an order, so parallel renewals cannot
-- overlap. Existing orders without period_days retain their original contract.
CREATE OR REPLACE FUNCTION public.ru_asi_settle_unified_subscription(
 p_order_id uuid,p_payment_id text,p_amount_minor bigint,p_currency text,p_status text,p_merchant_ref text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.ru_asi_subscription_orders%ROWTYPE; owner_account uuid; next_start timestamptz;
BEGIN
 IF p_merchant_ref IS NULL OR btrim(p_merchant_ref)='' THEN RETURN false; END IF;
 IF p_status IS NULL OR p_status NOT IN ('paid','cancelled') OR p_payment_id IS NULL THEN RETURN false; END IF;
 SELECT account_id INTO owner_account FROM public.ru_asi_subscription_orders WHERE id=p_order_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.accounts WHERE id=owner_account FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO o FROM public.ru_asi_subscription_orders
 WHERE id=p_order_id AND account_id=owner_account AND provider_payment_id=p_payment_id
 AND amount_minor=p_amount_minor AND currency=p_currency AND provider_merchant_ref=p_merchant_ref FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS (SELECT 1 FROM unnest(o.property_ids) q(property_id)
  WHERE NOT EXISTS (SELECT 1 FROM public.properties p WHERE p.id::text=q.property_id AND p.account_id=o.account_id)) THEN RETURN false; END IF;
 IF o.status=p_status THEN RETURN true; END IF;
 IF o.status<>'pending' THEN RETURN false; END IF;
 IF p_status='paid' AND o.period_days IS NOT NULL THEN
   IF EXISTS (SELECT 1 FROM unnest(o.property_ids) x WHERE NOT EXISTS (
      SELECT 1 FROM public.ru_commercial_pilot_lifecycle l WHERE l.account_id=o.account_id
      AND l.property_id=x AND l.status IN ('report_ready','continued') AND l.report_json IS NOT NULL
   )) THEN RETURN false; END IF;
   IF EXISTS (SELECT 1 FROM public.ru_asi_subscription_orders a
     WHERE a.account_id=o.account_id AND a.status='paid' AND a.ends_at>now()
     AND NOT(a.property_ids @> o.property_ids AND a.property_ids <@ o.property_ids)) THEN RETURN false; END IF;
   SELECT greatest(now(),coalesce(max(a.ends_at),now())) INTO next_start
   FROM public.ru_asi_subscription_orders a WHERE a.account_id=o.account_id AND a.status='paid'
   AND a.property_ids @> o.property_ids AND a.property_ids <@ o.property_ids;
   UPDATE public.ru_asi_subscription_orders SET status=p_status,verified_at=now(),
    starts_at=next_start,ends_at=next_start+interval '1 hour' * (o.period_days*24) WHERE id=o.id;
 ELSE
   UPDATE public.ru_asi_subscription_orders SET status=p_status,verified_at=now() WHERE id=o.id;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text,text) TO service_role;
CREATE FUNCTION public.ru_asi_bind_unified_order_payment(
 p_account_id uuid,p_order_id uuid,p_payment_id text,p_amount_minor bigint,p_currency text,p_merchant_ref text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.ru_asi_subscription_orders%ROWTYPE;
BEGIN
 IF p_merchant_ref IS NULL OR btrim(p_merchant_ref)='' THEN RETURN false; END IF;
 IF p_payment_id IS NULL OR p_payment_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
 PERFORM 1 FROM public.accounts WHERE id=p_account_id FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO o FROM public.ru_asi_subscription_orders WHERE id=p_order_id AND account_id=p_account_id
 AND status='pending' AND period_days IS NOT NULL AND amount_minor=p_amount_minor AND currency=p_currency AND provider_merchant_ref=p_merchant_ref FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF o.provider_payment_id IS NOT NULL THEN RETURN o.provider_payment_id=p_payment_id; END IF;
 UPDATE public.ru_asi_subscription_orders SET provider_payment_id=p_payment_id WHERE id=p_order_id;
 RETURN true;
 EXCEPTION WHEN unique_violation THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.ru_asi_bind_unified_order_payment(uuid,uuid,text,bigint,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_bind_unified_order_payment(uuid,uuid,text,bigint,text,text) TO service_role;
-- END UNIFIED MERCHANT BINDING
COMMIT;
