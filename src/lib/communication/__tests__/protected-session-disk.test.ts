import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const chatId = 42;
const a = { accountId:'fixture-A', guestId:'guest', propertyId:'p', reservationId:'stay', channel:'telegram' as const, authenticatedExternalRef:String(chatId) };
const b = { ...a, accountId:'fixture-B' };
let root: string;
async function fresh() {
  vi.resetModules();
  const scope = await import('../reliability');
  const store = await import('../conversation-session-store');
  return { ...scope, ...store };
}
async function save(m: Awaited<ReturnType<typeof fresh>>, binding: typeof a, name: string) {
  return m.withVerifiedGuestMemory(binding, async () => {
    m.patchAutonomousSessionCollectedData({ chatId, channel:'telegram', set:{ guest_name:name } });
    return String(m.communicationMemoryKey(chatId));
  });
}
async function read(m: Awaited<ReturnType<typeof fresh>>, binding: typeof a) {
  return m.withVerifiedGuestMemory(binding, async () => m.loadAutonomousSession(chatId)?.collected_data.guest_name);
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'asi-protected-session-test-'));
  vi.stubEnv('SESSION_STORE_DIR', root);
  vi.stubEnv('NODE_ENV', 'production');
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); fs.rmSync(root,{recursive:true,force:true}); });

describe('protected autonomous session on real disposable filesystem', () => {
  it('restores isolated accounts and stays from disk with no legacy import', async () => {
    const m = await fresh();
    m.patchAutonomousSessionCollectedData({chatId,channel:'telegram',set:{guest_name:'legacy'}});
    const ka = await save(m,a,'A');
    const kb = await save(m,b,'B');
    const other = {...a,reservationId:'other-stay'};
    await save(m,other,'other');
    expect(ka).not.toBe(kb);
    const dir = path.join(root,'asi-autonomous-scoped-v1');
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dir,ka+'.json')).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(dir)).toHaveLength(3);
    const cold = await fresh();
    expect(await read(cold,a)).toBe('A');
    expect(await read(cold,b)).toBe('B');
    expect(await read(cold,other)).toBe('other');
    expect(await read(cold,{...a,reservationId:'unknown'})).toBeUndefined();
    expect(cold.loadAutonomousSession(chatId)?.collected_data.guest_name).toBe('legacy');
  });
  it('rejects a copied file with a different scope marker', async () => {
    const m = await fresh();
    const ka = await save(m,a,'A');
    const kb = await save(m,b,'B');
    const dir = path.join(root,'asi-autonomous-scoped-v1');
    fs.copyFileSync(path.join(dir,ka+'.json'),path.join(dir,kb+'.json'));
    expect(await read(await fresh(),b)).toBeUndefined();
  });
  it('rejects a symlink and a world-readable scoped file', async () => {
    const m = await fresh();
    const ka = await save(m,a,'A');
    const kb = await save(m,b,'B');
    const dir = path.join(root,'asi-autonomous-scoped-v1');
    const fa = path.join(dir,ka+'.json'), fb = path.join(dir,kb+'.json');
    fs.unlinkSync(fb); fs.symlinkSync(fa,fb);
    expect(await read(await fresh(),b)).toBeUndefined();
    fs.chmodSync(fa,0o644);
    expect(await read(await fresh(),a)).toBeUndefined();
  });
  it('rejects a non-private scoped directory on cold read', async () => {
    const m = await fresh();
    await save(m,a,'A');
    fs.chmodSync(path.join(root,'asi-autonomous-scoped-v1'),0o755);
    expect(await read(await fresh(),a)).toBeUndefined();
  });
});
