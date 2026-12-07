import { logRuntimeReleaseBootOnce } from '@/lib/runtimeRelease';

export async function register() {
  // Ensure we only log on Node runtime.
  if (process.env.NEXT_RUNTIME && process.env.NEXT_RUNTIME !== 'nodejs') return;
  logRuntimeReleaseBootOnce();
  if (process.env.COMM_PUBLIC_VOICE_DEMO_ENABLED === '1') {
    const { initializePublicSttBudget } = await import('@/lib/communication/voice/public-stt-budget');
    if (!initializePublicSttBudget()) console.error('[communications] public STT budget unavailable; paid demo fails closed');
  }
}

