import { constants, lstatSync, realpathSync, mkdirSync, openSync, closeSync, fsyncSync, accessSync, fchmodSync, fstatSync, mkdtempSync, renameSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, resolve, dirname } from 'node:path';

// One shared private persistent directory per product deployment.
// Product-only STT and TTS have separate count bounds. Each slot is consumed
// before dispatch, including on subsequent failure. Money is reserved separately.
// O_EXCL is the cross-process lock; never refund or recycle an admitted slot.
export const DEFAULT_PUBLIC_STT_BUDGET_DIR = "/var/lib/asi-product/stt-quota";
const DAILY_MAX = 8;
export type PublicSttAdmission = 'allowed' | 'limit' | 'unavailable';
function privateDirectory(path: string) {
  const st = lstatSync(path);
  return st.isDirectory() && !st.isSymbolicLink() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0 && realpathSync(path) === path;
}
function sharedRoot(path:string){
  const root=lstatSync(path),parent=lstatSync(dirname(path));
  return path===DEFAULT_PUBLIC_STT_BUDGET_DIR&&root.isDirectory()&&root.uid===0&&
    (root.mode&0o7777)===0o2770&&parent.isDirectory()&&parent.uid===0&&
    (parent.mode&0o022)===0&&realpathSync(path)===path&&
    (process.getgroups?.()??[]).includes(root.gid);
}
function sharedDay(path:string,gid:number){
  const st=lstatSync(path);
  return st.isDirectory()&&st.gid===gid&&(st.mode&0o7777)===0o2770&&realpathSync(path)===path;
}
function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
/** Publish a complete shared day atomically, even under a restrictive umask.
 * The temporary directory is empty and receives its final group/mode before
 * publication. POSIX rename cannot replace a nonempty directory. A concurrent
 * winner with any consumed slot therefore cannot be reset. A crash before
 * publication leaves only an unused .day-* directory, never a broken day.
 */
function ensureSharedDay(root:string,day:string):boolean{
  const gid=lstatSync(root).gid;
  try{return sharedDay(day,gid);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const temp=mkdtempSync(join(root,'.day-'));
  let published=false;
  try{
    const fd=openSync(temp,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{if(fstatSync(fd).gid!==gid)throw Error('quota_group');fchmodSync(fd,0o2770);fsyncSync(fd);}finally{closeSync(fd);}
    try{renameSync(temp,day);published=true;}
    catch(e){if(!['EEXIST','ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code??''))throw e;}
    syncDirectory(root);
    return sharedDay(day,gid);
  }finally{if(!published)rmdirSync(temp);}
}
/** The shared canonical root must be provisioned by an administrator.
 * Explicit owner-only roots remain supported for isolated fixtures.
 * Never recreate a missing deployment root or reset consumed slots. */
export function initializePublicSttBudget(root = process.env.COMM_PUBLIC_STT_BUDGET_DIR || DEFAULT_PUBLIC_STT_BUDGET_DIR, allowCreate = false): boolean {
  if (!isAbsolute(root) || resolve(root) !== root) return false;
  try {
    if (root===DEFAULT_PUBLIC_STT_BUDGET_DIR){
      if(!sharedRoot(root))return false;
      accessSync(root,constants.W_OK|constants.X_OK);syncDirectory(root);return true;
    }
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
export function reservePublicSttAttempt(root = process.env.COMM_PUBLIC_STT_BUDGET_DIR || DEFAULT_PUBLIC_STT_BUDGET_DIR, now = new Date(), operation: 'stt' | 'tts' = 'stt'): PublicSttAdmission {
  if (!['stt','tts'].includes(operation) || !root || !isAbsolute(root) || resolve(root) !== root || !Number.isFinite(now.getTime())) return 'unavailable';
  try {
    // Do not create a missing root: a missing mount or deployment error must fail closed.
    const shared=root===DEFAULT_PUBLIC_STT_BUDGET_DIR;
    if(shared?!sharedRoot(root):!privateDirectory(root))return 'unavailable';
    const day = join(root, now.toISOString().slice(0, 10));
    if(shared){if(!ensureSharedDay(root,day))return 'unavailable';}
    else {mkdirSync(day,{recursive:true,mode:0o700});if(!privateDirectory(day))return 'unavailable';}
    syncDirectory(root);
    for (let slot = 1; slot <= DAILY_MAX; slot++) {
      let fd: number;
      try { fd = openSync(join(day, operation === 'stt' ? `attempt-${slot}` : `tts-attempt-${slot}`), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, shared?0o660:0o600); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
      try { if(shared){if(fstatSync(fd).gid!==lstatSync(root).gid)throw Error('quota_group');fchmodSync(fd,0o660);}fsyncSync(fd); } finally { closeSync(fd); }
      syncDirectory(day);
      return 'allowed';
    }
    return 'limit';
  } catch { return 'unavailable'; }
}

/** A permanent, nontransactional one-shot start intent. Kept for the life
 * of the financial request; never remove on timeout, crash or DB rollback.
 * The trusted service group owns the storage, not the requesting client.
 * A missing/insecure mount fails closed. */
export function reserveProductVoiceIntent(root:string,requestId:string):boolean{
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(requestId))return false;
  try{
    if(!isAbsolute(root)||resolve(root)!==root)return false;
    const shared=root===DEFAULT_PUBLIC_STT_BUDGET_DIR;
    if(shared?!sharedRoot(root):!privateDirectory(root))return false;
    const fd=openSync(join(root,'intent-'+requestId),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,shared?0o660:0o600);
    try{if(shared){if(fstatSync(fd).gid!==lstatSync(root).gid)throw Error('quota_group');fchmodSync(fd,0o660);}fsyncSync(fd);}finally{closeSync(fd);}
    syncDirectory(root);
    return true;
  }catch{return false;}
}
