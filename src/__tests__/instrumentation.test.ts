import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ releaseImport: vi.fn(), quotaImport: vi.fn(), log: vi.fn(), initialize: vi.fn(() => true) }));
vi.mock('@/lib/runtimeRelease', () => { mocks.releaseImport(); return { logRuntimeReleaseBootOnce: mocks.log }; });
vi.mock('@/lib/communication/voice/public-stt-budget', () => { mocks.quotaImport(); return { initializePublicSttBudget: mocks.initialize }; });
beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); vi.stubEnv('COMM_PUBLIC_VOICE_DEMO_ENABLED', '1'); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
describe('runtime-specific instrumentation', () => {
  it('does not import Node modules or initialize quota in Edge', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    await (await import('../instrumentation')).register();
    expect(mocks.releaseImport).not.toHaveBeenCalled(); expect(mocks.quotaImport).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled(); expect(mocks.initialize).not.toHaveBeenCalled();
  });
  it('initializes the quota only in enabled Node runtime', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await (await import('../instrumentation')).register();
    expect(mocks.log).toHaveBeenCalledOnce(); expect(mocks.initialize).toHaveBeenCalledOnce();
  });
  it('does not initialize disabled public voice in Node runtime', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs'); vi.stubEnv('COMM_PUBLIC_VOICE_DEMO_ENABLED', '0');
    await (await import('../instrumentation')).register();
    expect(mocks.log).toHaveBeenCalledOnce(); expect(mocks.initialize).not.toHaveBeenCalled();
  });
});
