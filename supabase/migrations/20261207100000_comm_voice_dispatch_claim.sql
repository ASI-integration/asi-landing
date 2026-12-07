BEGIN;
-- ENG-03: candidate migration, never apply to production without release review.
-- The existing attempt remains the sole communication reservation.
ALTER TABLE asi_comm_finance.attempt
 ADD COLUMN dispatch_claimed_at timestamptz;
-- Dedicated non-login capability, no members or credentials provisioned here.
CREATE ROLE asi_comm_dispatch_executor NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA asi_comm_finance TO asi_comm_dispatch_executor;

CREATE FUNCTION asi_comm_finance.claim_committed_dispatch(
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
REVOKE ALL ON FUNCTION asi_comm_finance.claim_committed_dispatch(uuid,text,text,text,text,bigint)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION asi_comm_finance.claim_committed_dispatch(uuid,text,text,text,text,bigint)
 TO asi_comm_dispatch_executor;
COMMIT;
