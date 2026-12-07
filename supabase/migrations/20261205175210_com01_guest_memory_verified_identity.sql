-- COM-01: additive, service-role-only guest memory and verified channel links.
-- No migration is applied by application deploy. No legacy identity is backfilled.
ALTER TABLE public.guest_memory_profiles
  ADD COLUMN IF NOT EXISTS corporate_profile JSONB
  CHECK (corporate_profile IS NULL OR (
    jsonb_typeof(corporate_profile) = 'object'
    AND corporate_profile ?& ARRAY['companyId','companyName','source','sourceRef','verifiedAt']
    AND jsonb_typeof(corporate_profile->'companyId') = 'string'
    AND jsonb_typeof(corporate_profile->'companyName') = 'string'
    AND jsonb_typeof(corporate_profile->'source') = 'string'
    AND corporate_profile->>'source' IN ('verified_booking','operator_confirmed')
    AND jsonb_typeof(corporate_profile->'sourceRef') = 'string'
    AND jsonb_typeof(corporate_profile->'verifiedAt') = 'string'
    AND char_length(corporate_profile->>'companyId') BETWEEN 1 AND 120
    AND char_length(corporate_profile->>'companyName') BETWEEN 1 AND 160
    AND char_length(corporate_profile->>'sourceRef') BETWEEN 1 AND 160
    AND corporate_profile - ARRAY['companyId','companyName','source','sourceRef','verifiedAt'] = '{}'::jsonb
  ));

CREATE TABLE IF NOT EXISTS public.guest_memory_channel_bindings (
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  guest_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('telegram','vk','email','phone','whatsapp','max')),
  external_ref_hash TEXT NOT NULL CHECK (external_ref_hash ~ '^[0-9a-f]{64}$'),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('verified_booking','operator_confirmed')),
  source_ref TEXT NOT NULL CHECK (char_length(source_ref) BETWEEN 1 AND 160),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, channel, external_ref_hash),
  FOREIGN KEY (account_id, guest_id)
    REFERENCES public.guest_memory_profiles(account_id, guest_id) ON DELETE CASCADE
);

ALTER TABLE public.guest_memory_channel_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.guest_memory_channel_bindings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.guest_memory_channel_bindings TO service_role;
CREATE INDEX IF NOT EXISTS idx_guest_memory_channel_bindings_guest
  ON public.guest_memory_channel_bindings(account_id, guest_id);
COMMENT ON TABLE public.guest_memory_channel_bindings IS
  'Account-scoped verified links only; no automatic association from phone/email/name/reference. No raw channel identifier is stored.';
