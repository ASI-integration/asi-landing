BEGIN;
-- Pending local orders may exist without a provider payment. No provider call
-- or entitlement is granted here. Existing already-bound orders are preserved.
ALTER TABLE public.ru_asi_subscription_orders ALTER COLUMN provider_payment_id DROP NOT NULL;
ALTER TABLE public.ru_asi_subscription_orders ADD COLUMN period_days integer CHECK(period_days BETWEEN 1 AND 366);
ALTER TABLE public.ru_asi_subscription_orders ADD CONSTRAINT ru_asi_paid_provider_required
 CHECK(status NOT IN ('paid','revoked') OR provider_payment_id IS NOT NULL);
CREATE FUNCTION public.ru_asi_prepare_unified_order(
 p_account_id uuid,p_property_ids text[],p_amount_minor bigint,p_period_days integer
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE ids text[]; existing public.ru_asi_subscription_orders%ROWTYPE; order_id uuid;
BEGIN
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
     AND existing.provider_payment_id IS NULL THEN RETURN existing.id; END IF;
   RETURN NULL;
 END IF;
 INSERT INTO public.ru_asi_subscription_orders(account_id,property_ids,amount_minor,period_days,starts_at,ends_at)
 VALUES(p_account_id,ids,p_amount_minor,p_period_days,now(),now()+interval '1 hour' * (p_period_days*24))
 RETURNING id INTO order_id;
 RETURN order_id;
END $$;
REVOKE ALL ON FUNCTION public.ru_asi_prepare_unified_order(uuid,text[],bigint,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_prepare_unified_order(uuid,text[],bigint,integer) TO service_role;

-- New orders start at verified settlement, not at clicking "prepare".
-- Serialize by account before locking an order, so parallel renewals cannot
-- overlap. Existing orders without period_days retain their original contract.
CREATE OR REPLACE FUNCTION public.ru_asi_settle_unified_subscription(
 p_order_id uuid,p_payment_id text,p_amount_minor bigint,p_currency text,p_status text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.ru_asi_subscription_orders%ROWTYPE; owner_account uuid; next_start timestamptz;
BEGIN
 IF p_status IS NULL OR p_status NOT IN ('paid','cancelled') OR p_payment_id IS NULL THEN RETURN false; END IF;
 SELECT account_id INTO owner_account FROM public.ru_asi_subscription_orders WHERE id=p_order_id;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.accounts WHERE id=owner_account FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO o FROM public.ru_asi_subscription_orders
 WHERE id=p_order_id AND account_id=owner_account AND provider_payment_id=p_payment_id
 AND amount_minor=p_amount_minor AND currency=p_currency FOR UPDATE;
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
REVOKE ALL ON FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text) TO service_role;
CREATE FUNCTION public.ru_asi_bind_unified_order_payment(
 p_account_id uuid,p_order_id uuid,p_payment_id text,p_amount_minor bigint,p_currency text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.ru_asi_subscription_orders%ROWTYPE;
BEGIN
 IF p_payment_id IS NULL OR p_payment_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
 PERFORM 1 FROM public.accounts WHERE id=p_account_id FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO o FROM public.ru_asi_subscription_orders WHERE id=p_order_id AND account_id=p_account_id
 AND status='pending' AND period_days IS NOT NULL AND amount_minor=p_amount_minor AND currency=p_currency FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF o.provider_payment_id IS NOT NULL THEN RETURN o.provider_payment_id=p_payment_id; END IF;
 UPDATE public.ru_asi_subscription_orders SET provider_payment_id=p_payment_id WHERE id=p_order_id;
 RETURN true;
 EXCEPTION WHEN unique_violation THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.ru_asi_bind_unified_order_payment(uuid,uuid,text,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_bind_unified_order_payment(uuid,uuid,text,bigint,text) TO service_role;
CREATE TABLE public.ru_rental_connection_drafts (
 account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
 slot uuid NOT NULL,
 draft jsonb NOT NULL CHECK(jsonb_typeof(draft)='object'),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,slot)
);
ALTER TABLE public.ru_rental_connection_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ru_rental_connection_drafts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.ru_rental_connection_drafts TO service_role;
CREATE POLICY ru_rental_drafts_service_only ON public.ru_rental_connection_drafts
 FOR ALL TO service_role USING(true) WITH CHECK(true);
COMMIT;
