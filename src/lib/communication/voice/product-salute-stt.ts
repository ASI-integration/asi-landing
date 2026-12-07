import { guardExternalEffect } from '@/lib/safety/no-external-effects';
import { randomUUID } from 'node:crypto';
import { normalizeProductSttPcm } from './product-stt-audio';
import { productSaluteSttConfig } from './product-salute-config';

const OAUTH = 'https://ngw.devices.sberbank.ru:9443/api/v2/oauth';
const STT = 'https://smartspeech.sber.ru/rest/v1/speech:recognize';
let cache: {credentials:string;scope:string;token:string;expires:number} | undefined;
let pending: {credentials:string;scope:string;promise:Promise<string>} | undefined;
function fail(): never { throw Error('PRODUCT_SALUTE_STT_UNAVAILABLE'); }
async function json(url:string, init:RequestInit):Promise<any> {
  guardExternalEffect('voice.saluteStt');
  const response = await fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(30000)});
  if (!response.ok || !response.body) return fail();
  const reader=response.body.getReader(); let total=0; const chunks:Uint8Array[]=[];
  try { for (;;) { const r=await reader.read(); if(r.done)break; total+=r.value.length; if(total>262144) return fail(); chunks.push(r.value); } }
  finally { await reader.cancel().catch(()=>{}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function token(config:NonNullable<ReturnType<typeof productSaluteSttConfig>>):Promise<string> {
  if(cache?.credentials===config.credentials && cache.scope===config.scope && cache.expires>Date.now()+60000) return cache.token;
  if(pending?.credentials===config.credentials && pending.scope===config.scope) return pending.promise;
  const promise=(async()=>{
    const data=await json(OAUTH,{method:'POST',headers:{Authorization:'Basic '+config.credentials,RqUID:randomUUID(),'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:new URLSearchParams({scope:config.scope})});
    if(typeof data.access_token!=='string'||!data.access_token||data.access_token.length>16000||/\s/.test(data.access_token)||!Number.isFinite(data.expires_at)||data.expires_at<=Date.now())return fail();
    cache={...config,token:data.access_token,expires:Math.min(data.expires_at,Date.now()+1800000)}; return data.access_token as string;
  })();
  pending={...config,promise};
  try{return await promise;}finally{if(pending?.promise===promise)pending=undefined;}
}
export async function transcribeProductSalute(audio:ArrayBuffer):Promise<string> {
  guardExternalEffect('voice.saluteStt');
  const config=productSaluteSttConfig(); if(!config)return fail();
  const pcm=await normalizeProductSttPcm(audio); const access=await token(config);
  const data=await json(STT,{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'audio/x-pcm;bit=16;rate=16000',Accept:'application/json'},body:new Uint8Array(pcm)});
  if(data.status!==200||!Array.isArray(data.result)||!data.result.length)return fail();
  const text=data.result[0]?.normalized_text??data.result[0]?.text;
  if(typeof text!=='string'||!text.trim()||text.length>16000)return fail();
  return text.trim();
}
