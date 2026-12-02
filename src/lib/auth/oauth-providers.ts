/**
 * Login IdP registry — Google is implemented; Yandex ID and VK ID are reserved.
 * Channel-connect VK routes under /api/connect/vk remain separate from user login.
 */

export type AuthLoginProviderId = 'google' | 'yandex' | 'vk';

export type AuthLoginProviderDescriptor = {
  id: AuthLoginProviderId;
  labelRu: string;
  enabled: boolean;
  startPath?: string;
};

function envEnabled(key: string): boolean {
  return (process.env[key] || '').trim().length > 0;
}

export function listAuthLoginProviders(): AuthLoginProviderDescriptor[] {
  const googleEnabled = envEnabled('GOOGLE_CLIENT_ID') || envEnabled('NEXT_PUBLIC_GOOGLE_CLIENT_ID');
  return [
    {
      id: 'google',
      labelRu: 'Google',
      enabled: googleEnabled,
      startPath: '/api/auth/google/start',
    },
    {
      id: 'yandex',
      labelRu: 'Яндекс ID',
      enabled: false,
    },
    {
      id: 'vk',
      labelRu: 'VK ID',
      enabled: false,
    },
  ];
}