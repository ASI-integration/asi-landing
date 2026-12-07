-- Additive, service-only order contract; no prices, grants, or live payments seeded.
CREATE TABLE public.ru_asi_subscription_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  property_ids text[] NOT NULL CHECK (cardinality(property_ids) > 0 AND array_position(property_ids, NULL) IS NULL),
  plan_code text NOT NULL DEFAULT 'asi_global_unified_v1' CHECK (plan_code = 'asi_global_unified_v1'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 9007199254740991),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency = 'RUB'),
  provider_payment_id text NOT NULL UNIQUE CHECK (length(provider_payment_id) > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled','revoked')),
  verified_at timestamptz,
  CHECK (status NOT IN ('paid','cancelled','revoked') OR verified_at IS NOT NULL)
);
ALTER TABLE public.ru_asi_subscription_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ru_asi_subscription_orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ru_asi_subscription_orders TO service_role;
CREATE POLICY ru_asi_orders_service_only ON public.ru_asi_subscription_orders
  FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE INDEX ru_asi_orders_account_period ON public.ru_asi_subscription_orders(account_id, status, ends_at);

CREATE FUNCTION public.ru_asi_has_active_subscription(p_account_id uuid, p_property_id text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ru_asi_subscription_orders o
    JOIN public.properties p ON p.id::text = p_property_id AND p.account_id = o.account_id
    WHERE o.account_id = p_account_id AND p_property_id = ANY(o.property_ids)
      AND o.plan_code = 'asi_global_unified_v1' AND o.status = 'paid'
      AND o.verified_at IS NOT NULL AND now() >= o.starts_at AND now() < o.ends_at
  );
$$;

CREATE FUNCTION public.ru_asi_settle_unified_subscription(
  p_order_id uuid, p_payment_id text, p_amount_minor bigint, p_currency text, p_status text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE o public.ru_asi_subscription_orders%ROWTYPE;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('paid','cancelled') THEN RETURN false; END IF;
  SELECT * INTO o FROM public.ru_asi_subscription_orders
    WHERE id = p_order_id AND provider_payment_id = p_payment_id
      AND amount_minor = p_amount_minor AND currency = p_currency FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(o.property_ids) AS q(property_id)
    WHERE NOT EXISTS (SELECT 1 FROM public.properties p WHERE p.id::text = q.property_id AND p.account_id = o.account_id)
  ) THEN RETURN false; END IF;
  IF o.status = p_status THEN RETURN true; END IF;
  IF o.status <> 'pending' THEN RETURN false; END IF;
  UPDATE public.ru_asi_subscription_orders SET status = p_status, verified_at = now() WHERE id = o.id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.ru_asi_has_active_subscription(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ru_asi_has_active_subscription(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ru_asi_settle_unified_subscription(uuid,text,bigint,text,text) TO service_role;
