-- Global auth registration: email verification, password reset tokens, OAuth identities.
-- Application access remains iron-session + service role (not Supabase Auth JWT).

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS session_generation BIGINT NOT NULL DEFAULT 1;

-- email_verified_at is not backfilled here: existing users prove ownership via
-- email link, password reset, or explicit OAuth link — not inferred from signup age.

CREATE TABLE IF NOT EXISTS public.auth_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'yandex', 'vk')),
  provider_subject TEXT NOT NULL,
  email_at_link_time TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_identities_provider_subject_unique UNIQUE (provider, provider_subject),
  CONSTRAINT auth_identities_user_provider_unique UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_auth_identities_user_id ON public.auth_identities(user_id);

CREATE TABLE IF NOT EXISTS public.auth_email_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  token_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_user_purpose
  ON public.auth_email_tokens(user_id, purpose);
CREATE INDEX IF NOT EXISTS idx_auth_email_tokens_hash
  ON public.auth_email_tokens(token_hash);

ALTER TABLE public.auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_identities FORCE ROW LEVEL SECURITY;
ALTER TABLE public.auth_email_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_email_tokens FORCE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.auth_identities FROM anon, authenticated, PUBLIC;
REVOKE ALL PRIVILEGES ON TABLE public.auth_email_tokens FROM anon, authenticated, PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_identities TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_email_tokens TO service_role;

-- Cross-instance auth rate limiting (service role only; iron-session app tier).
CREATE TABLE IF NOT EXISTS public.auth_rate_buckets (
  bucket_key TEXT PRIMARY KEY,
  hit_count INTEGER NOT NULL,
  window_expires_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE public.auth_rate_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_buckets FORCE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.auth_rate_buckets FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.auth_rate_buckets TO service_role;

CREATE OR REPLACE FUNCTION public.auth_reserve_rate_limit(
  p_bucket_key TEXT,
  p_max_hits INTEGER,
  p_window_seconds INTEGER
) RETURNS TABLE(allowed BOOLEAN, retry_after_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := NOW();
  v_count INTEGER;
  v_exp TIMESTAMPTZ;
BEGIN
  INSERT INTO public.auth_rate_buckets AS b (bucket_key, hit_count, window_expires_at)
  VALUES (
    p_bucket_key,
    1,
    v_now + MAKE_INTERVAL(secs => GREATEST(p_window_seconds, 1))
  )
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    hit_count = CASE
      WHEN b.window_expires_at <= v_now THEN 1
      ELSE b.hit_count + 1
    END,
    window_expires_at = CASE
      WHEN b.window_expires_at <= v_now
      THEN v_now + MAKE_INTERVAL(secs => GREATEST(p_window_seconds, 1))
      ELSE b.window_expires_at
    END
  RETURNING b.hit_count, b.window_expires_at INTO v_count, v_exp;

  IF v_count > p_max_hits THEN
    allowed := FALSE;
    retry_after_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_exp - v_now)))::INTEGER);
    RETURN NEXT;
    RETURN;
  END IF;

  allowed := TRUE;
  retry_after_seconds := 0;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.auth_reserve_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_reserve_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

-- Single-transaction reset: consume reset token + rotate password + bump session_generation.
CREATE OR REPLACE FUNCTION public.auth_reset_password_atomic(
  p_token_hash TEXT,
  p_password_hash TEXT
) RETURNS TABLE(user_id UUID, new_generation BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token_id UUID;
  v_user UUID;
  v_current BIGINT;
  v_next BIGINT;
BEGIN
  SELECT t.id, t.user_id
  INTO v_token_id, v_user
  FROM public.auth_email_tokens t
  WHERE t.token_hash = p_token_hash
    AND t.purpose = 'reset_password'
    AND t.used_at IS NULL
    AND t.expires_at > NOW()
  FOR UPDATE;

  IF v_token_id IS NULL OR v_user IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.auth_email_tokens
  SET used_at = NOW()
  WHERE id = v_token_id AND used_at IS NULL;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT u.session_generation
  INTO v_current
  FROM public.users u
  WHERE u.id = v_user
  FOR UPDATE;

  IF v_current IS NULL THEN
    RETURN;
  END IF;

  v_next := v_current + 1;
  UPDATE public.users
  SET password_hash = p_password_hash, session_generation = v_next
  WHERE id = v_user AND session_generation = v_current;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'session_generation_conflict';
  END IF;

  user_id := v_user;
  new_generation := v_next;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.auth_reset_password_atomic(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auth_reset_password_atomic(TEXT, TEXT) TO service_role;