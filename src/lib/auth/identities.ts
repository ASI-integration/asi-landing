import { supabase } from '@/lib/supabase';

export type AuthIdentityProvider = 'google' | 'yandex' | 'vk';

export type AuthIdentityRow = {
  id: string;
  user_id: string;
  provider: AuthIdentityProvider;
  provider_subject: string;
  email_at_link_time: string | null;
  created_at: string;
};

export async function findIdentityByProviderSubject(
  provider: AuthIdentityProvider,
  providerSubject: string,
): Promise<AuthIdentityRow | null> {
  const { data, error } = await supabase
    .from('auth_identities')
    .select('id, user_id, provider, provider_subject, email_at_link_time, created_at')
    .eq('provider', provider)
    .eq('provider_subject', providerSubject)
    .maybeSingle();
  if (error) throw error;
  return (data as AuthIdentityRow | null) ?? null;
}

export async function listIdentitiesForUser(userId: string): Promise<AuthIdentityRow[]> {
  const { data, error } = await supabase
    .from('auth_identities')
    .select('id, user_id, provider, provider_subject, email_at_link_time, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data as AuthIdentityRow[]) ?? [];
}

export async function linkIdentity(input: {
  userId: string;
  provider: AuthIdentityProvider;
  providerSubject: string;
  emailAtLinkTime: string;
}): Promise<void> {
  const { error } = await supabase.from('auth_identities').insert({
    user_id: input.userId,
    provider: input.provider,
    provider_subject: input.providerSubject,
    email_at_link_time: input.emailAtLinkTime,
  });
  if (error) throw error;
}