export async function register() {
  // Next.js compiles instrumentation for Node.js and Edge independently.
  // Keep Node-only dependencies inside the statically eliminated runtime branch.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logRuntimeReleaseBootOnce } = await import('@/lib/runtimeRelease');
    logRuntimeReleaseBootOnce();
    if (process.env.COMM_PUBLIC_VOICE_DEMO_ENABLED === '1') {
      const { initializePublicSttBudget } = await import('@/lib/communication/voice/public-stt-budget');
      if (!initializePublicSttBudget()) console.error('[communications] public STT budget unavailable; paid demo fails closed');
    }
  }
}
