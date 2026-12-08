import { constants, lstatSync, realpathSync, mkdirSync, openSync, closeSync, fsyncSync, accessSync } from 'node:fs';
import { isAbsolute, join, resolve, dirname } from 'node:path';

// One shared private persistent directory per product deployment.
// Product-only STT and TTS share this count bound. Each slot is consumed
// before dispatch, including on subsequent failure. Money is reserved separately.
// O_EXCL is the cross-process lock; never refund or recycle an admitted slot.
export const DEFAULT_PUBLIC_STT_BUDGET_DIR = "/var/lib/asi-dc/stt-quota";
const DAILY_MAX = 8;
export type PublicSttAdmission = 'allowed' | 'limit' | 'unavailable';
function privateDirectory(path: string) {
  const st = lstatSync(path);
  return st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0 && realpathSync(path) === path;
}
function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
/** Provision once at product startup. Only the canonical default leaf may be
 * auto-created, inside the existing trusted private service-account home.
 * Explicit custom mounts must already exist. Never recreate storage on admission. */
export function initializePublicSttBudget(root = process.env.COMM_PUBLIC_STT_BUDGET_DIR || DEFAULT_PUBLIC_STT_BUDGET_DIR, allowCreate = root === DEFAULT_PUBLIC_STT_BUDGET_DIR): boolean {
  if (!isAbsolute(root) || resolve(root) !== root) return false;
  try {
    if (allowCreate) {
      if (!privateDirectory(dirname(root))) return false;
      try { mkdirSync(root, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      syncDirectory(dirname(root));
    }
    if (!privateDirectory(root)) return false;
    accessSync(root, constants.W_OK | constants.X_OK);
    syncDirectory(root);
    return true;
  } catch { return false; }
}
export function reservePublicSttAttempt(root = process.env.COMM_PUBLIC_STT_BUDGET_DIR || DEFAULT_PUBLIC_STT_BUDGET_DIR, now = new Date()): PublicSttAdmission {
  if (!root || !isAbsolute(root) || resolve(root) !== root || !Number.isFinite(now.getTime())) return 'unavailable';
  try {
    // Do not create a missing root: a missing mount or deployment error must fail closed.
    if (!privateDirectory(root)) return 'unavailable';
    const day = join(root, now.toISOString().slice(0, 10));
    try { mkdirSync(day, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    if (!privateDirectory(day)) return 'unavailable';
    syncDirectory(root);
    for (let slot = 1; slot <= DAILY_MAX; slot++) {
      let fd: number;
      try { fd = openSync(join(day, `attempt-${slot}`), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
      try { fsyncSync(fd); } finally { closeSync(fd); }
      syncDirectory(day);
      return 'allowed';
    }
    return 'limit';
  } catch { return 'unavailable'; }
}
