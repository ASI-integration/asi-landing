-- Candidate only: requires independent review and registration as migration.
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
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION asi_comm_finance.guest_scope_current(uuid) FROM PUBLIC,anon,authenticated,service_role,asi_comm_dispatch_executor;

-- Private read-only API for the trusted server's verified inbound scope.
-- Never exposes identity values, never provisions a binding, never authorizes spend.
CREATE FUNCTION asi_comm_finance.verify_guest_binding(
 p_session uuid,p_account uuid,p_guest text,p_property text,p_booking text,p_channel text,p_ref_hash text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
 IF NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN jsonb_build_object('allowed',false,'reason','guest_binding_denied'); END IF;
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

CREATE OR REPLACE FUNCTION asi_comm_finance.claim_committed_dispatch(
 p_request uuid,p_hash text,p_provider text,p_model text,p_operation text,p_maximum bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
 IF NOT asi_comm_finance.guest_scope_current(b.id) THEN RETURN jsonb_build_object('allowed',false); END IF;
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
COMMIT;
