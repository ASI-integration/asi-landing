import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { getTrustedAppOrigin } from '@/lib/auth/app-url';
import { authOutboundNoSend } from '@/lib/auth/access-policy';

export type AuthMailTemplate = 'verify_email' | 'reset_password';

export type AuthMailDispatchResult = {
  noSend: boolean;
  previewPath?: string;
};

export function buildAuthActionPath(template: AuthMailTemplate, rawToken: string): string {
  if (template === 'verify_email') {
    return `/ru/auth/verify?token=${encodeURIComponent(rawToken)}`;
  }
  return `/ru/auth/reset-password?token=${encodeURIComponent(rawToken)}`;
}

/**
 * Outbound auth mail is synthetic unless EMAIL_AUTO_SEND=YES and ASI_SYNTHETIC_NO_SEND is off.
 */
export async function dispatchAuthTransactionalEmail(input: {
  to: string;
  template: AuthMailTemplate;
  rawToken: string;
}): Promise<AuthMailDispatchResult> {
  const previewPath = buildAuthActionPath(input.template, input.rawToken);
  const origin = getTrustedAppOrigin();
  const previewUrl = `${origin}${previewPath}`;

  if (authOutboundNoSend()) {
    try {
      guardExternalEffect('auth_transactional_email');
    } catch {
      /* expected under ASI_SYNTHETIC_NO_SEND=YES */
    }
    console.info('[AuthEmail][synthetic]', {
      to: input.to,
      template: input.template,
      path: previewPath.split('?')[0],
    });
    return { noSend: true, previewPath };
  }

  console.info('[AuthEmail][draft]', {
    to: input.to,
    template: input.template,
    path: previewPath.split('?')[0],
    note: 'EMAIL_AUTO_SEND not enabled — no provider dispatch',
  });
  return { noSend: true, previewPath };
}