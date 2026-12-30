// Counts live for this browser tab only. No user text, IDs, contacts or third-party requests.
export const topics = ['location','guest-communications','booking-management','channel-manager','remote-management'];
export const stages = ['start','learn','details','example','question','decision','stop'];
const events = ['view','enter','step','demo','faq','choose','decline','success','exit'];
const questions = ['0','1','2','3','price','status','other','none'];
const storeKey = 'asi.maria.stats.v1';
const referralKey = 'asi.maria.pending.v1';

export function count(product:string, stage:string, event:string, reason = 'none') {
  if (typeof window === 'undefined' || !topics.includes(product) || !stages.includes(stage) ||
      !events.includes(event) || !questions.includes(reason)) return;
  try {
    const key = [product,stage,event,reason].join('/');
    const log = JSON.parse(sessionStorage.getItem(storeKey) || '{}');
    log[key] = (Number.isSafeInteger(log[key]) ? log[key] : 0) + 1;
    sessionStorage.setItem(storeKey, JSON.stringify(log));
  } catch { /* Reading and navigation also work without storage. */ }
}

export function selectPilot(product:string) {
  count(product,'decision','choose');
  try {
    if (topics.includes(product)) sessionStorage.setItem(referralKey, JSON.stringify([product,Date.now()]));
  } catch { /* Optional metrics. */ }
}

export function pilotAccepted() {
  try {
    const pending = sessionStorage.getItem(referralKey);
    if (!pending) return;
    sessionStorage.removeItem(referralKey);
    const [product,time] = JSON.parse(pending);
    const age = Date.now() - time;
    if (age >= 0 && age < 1800000) count(product,'decision','success');
  } catch { /* Never affect submission. */ }
}

const topicKey='asi.maria.setup.v2';
export function rememberTopic(product:string){
  if (!topics.includes(product)) return;
  try {sessionStorage.setItem(topicKey,JSON.stringify([product,Date.now()]));} catch {}
}
export function clearTopic(){
  try {sessionStorage.removeItem(topicKey);} catch {}
}
export function selectedTopic():string{
  try {
    const [product,time]=JSON.parse(sessionStorage.getItem(topicKey)||'[]');
    const age=Date.now()-time;
    if (topics.includes(product) && Number.isSafeInteger(time) && age>=0 && age<1800000) return product;
  } catch {}
  return '';
}
