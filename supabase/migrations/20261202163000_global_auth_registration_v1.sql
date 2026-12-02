-- Global auth registration: email verification, password reset tokens, OAuth identities.
-- Application access remains iron-session + service role (not Supabase Auth JWT).

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS session_generation BIGINT NOT NULL DEFAULT 1;

UPDATE public.users
SET email_verified_at = created_at
WHERE email_verified_at IS NULL;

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