/** Product gate: full dashboard after email verification (bypass only for explicit owner/test flags). */
export function requiresEmailVerification(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.ASI_AUTH_SKIP_EMAIL_VERIFICATION !== 'YES';
}

export function authOutboundNoSend(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.ASI_SYNTHETIC_NO_SEND === 'YES' || env.EMAIL_AUTO_SEND !== 'YES';
}

/** Local/staging only: expose synthetic verify paths in API JSON (never in production). */
export function authDebugSyntheticPathsEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
  nodeEnv: string | undefined = env.NODE_ENV,
): boolean {
  return nodeEnv !== 'production' && env.ASI_AUTH_DEBUG_SYNTHETIC_PATHS === 'YES';
}