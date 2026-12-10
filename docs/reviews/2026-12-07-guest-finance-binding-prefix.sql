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
