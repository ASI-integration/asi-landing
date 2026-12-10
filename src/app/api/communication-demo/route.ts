import { detectProductTranscriptLanguage, resolveSupportedProductLanguage, UNSUPPORTED_GUEST_LANGUAGE_REPLY } from '@/lib/communication/voice/product-language';
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { productCloudWhisperSelected, productSaluteSttSelected } from '@/lib/communication/voice/product-salute-config';
import { transcribeProductCloudWhisper } from '@/lib/communication/voice/product-cloud-whisper-stt';
import { decideCommunicationAutopilotResponse, composeCommunicationAutopilotContextReply } from '@/lib/communication/autopilot';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const COOKIE = 'asi_comm_demo';
const TTL = 8 * 60 * 1000;
const MAX_SESSIONS = 1024;
let publicVoiceBusy = false;
const sessions = new Map<string, { expires: number; count: number }>();
function result(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
async function readInput(req: Request): Promise<{text:string;lang:'ru'|'en'|undefined} | null> {
  if (!req.headers.get('content-type')?.startsWith('application/json') || !req.body) return null;
  const reader = req.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) { const r = await reader.read(); if (r.done) break; size += r.value.length; if (size > 4096) return null; chunks.push(r.value); }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Object.keys(value).some(k => k !== 'text' && k !== 'lang') || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 1000 || typeof value.lang !== 'string' || value.lang.length > 35) return null;
    return { text: value.text.trim(), lang: value.lang === 'ru' || value.lang === 'en' ? (()=>{const detected=detectProductTranscriptLanguage(value.text);return detected==='ru'||detected==='en'?detected:undefined;})() : undefined };
  } catch { return null; } finally { await reader.cancel().catch(() => undefined); }
}

async function readVoice(req:Request):Promise<ArrayBuffer|null> {
  if(!req.body)return null;
  const reader=req.body.getReader();const parts:Uint8Array[]=[];let total=0;
  try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.length;if(total>2*1024*1024)return null;parts.push(r.value);}return total?new Uint8Array(Buffer.concat(parts)).buffer:null;}
  catch{return null;}finally{await reader.cancel().catch(()=>undefined);}
}
/** Anonymous sample data only. Paid STT requires the server-side finance and dispatch runtime;
 * no tenant records, LLM, TTS, outbound adapters or operational writes. */
export async function POST(req: Request) {
  const isVoice=req.headers.get('content-type')==='application/octet-stream';
  if(isVoice&&(process.env.COMM_PUBLIC_VOICE_DEMO_ENABLED!=='1'||!productCloudWhisperSelected()||productSaluteSttSelected()||process.env.VOICE_TRANSCRIPTION_DISABLED==='1'))return result({ok:false,error:'voice_demo_disabled'},503);
  if(isVoice&&req.headers.get('origin')!==new URL(req.url).origin)return result({ok:false,error:'forbidden'},403);
  let input=isVoice?null:await readInput(req);
  if(!isVoice&&!input)return result({ok:false,error:'invalid_input'},400);
  const now=Date.now();
  for (const [id,s] of sessions) if (s.expires <= now) sessions.delete(id);
  const provided = req.headers.get('cookie')?.split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
  let id = provided;
  let session = id ? sessions.get(id) : undefined;
  if (provided && !session) {
    // The old cookie no longer identifies an active quota window. Clear it,
    // but do not admit this request; the next request must obtain a fresh session.
    const response=result({ok:false,error:'demo_session_expired',retryAfterMs:0},429);
    response.cookies.set(COOKIE,'',{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/api/communication-demo',maxAge:0});
    return response;
  }
  if (!session) {
    if (sessions.size >= MAX_SESSIONS) return result({ok:false,error:'demo_busy'},429);
    id=randomUUID(); session={expires:now+TTL,count:0}; sessions.set(id,session);
  }
  if (session.count >= 8) return result({ok:false,error:'demo_limit',retryAfterMs:Math.max(0,session.expires-Date.now())},429);
  if(isVoice&&publicVoiceBusy)return result({ok:false,error:'voice_demo_limit'},429);
  session.count++;
  let reservedVoice=false;
  try {
    if(isVoice){
      publicVoiceBusy=true;reservedVoice=true;
      const audio=await readVoice(req);if(!audio)return result({ok:false,error:'invalid_audio'},400);
      const stt = await transcribeProductCloudWhisper(audio).catch(() => null);
      if (!stt?.text) return result({ok:false,error:'stt_unavailable'},503);
      const detected=resolveSupportedProductLanguage({text:stt.text,language:stt.language,unsupportedLanguage:stt.unsupportedLanguage});
      if(!detected){
        const response=result({ok:true,reply:UNSUPPORTED_GUEST_LANGUAGE_REPLY,action:'needs_context',remaining:8-session.count,retryAfterMs:Math.max(0,session.expires-Date.now()),transcript:stt.text});
        if(!provided)response.cookies.set(COOKIE,id!,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/api/communication-demo',maxAge:Math.max(0,Math.ceil((session.expires-Date.now())/1000))});
        return response;
      }
      input={text:stt.text,lang:detected};
    }
    if(!input)return result({ok:false,error:'invalid_input'},400);
    if(!input.lang){
      const response=result({ok:true,reply:UNSUPPORTED_GUEST_LANGUAGE_REPLY,action:'needs_context',remaining:8-session.count,retryAfterMs:Math.max(0,session.expires-Date.now())});
      if(!provided)response.cookies.set(COOKIE,id!,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/api/communication-demo',maxAge:Math.max(0,Math.ceil((session.expires-Date.now())/1000))});
      return response;
    }
    const candidate=decideCommunicationAutopilotResponse({ channel:'telegram', messageText:input.text, context:{
      session:{language:input.lang}, booking:{id:'demo-booking',verified:true,checkInTime:'14:00',checkoutTime:'12:00',earlyCheckInAvailable:false,lateCheckoutAvailable:false},
      object:{id:'demo-object',name:'Demo',parkingText:input.lang==='ru'?'Бесплатная парковка во дворе.':'Free parking in the courtyard.'},
      bookingVerified:true,propertyResolved:true,
    }});
    const decision=candidate.metadata.urgent?{...candidate,action:'escalate' as const}:candidate;
    // Never claim that an actual booking, task or escalation was created.
    const reply=decision.action==='auto_reply'
      ? composeCommunicationAutopilotContextReply({decision,lang:input.lang})
      : decision.action==='escalate'
        ? (input.lang==='ru'?'В рабочем режиме этот запрос требует участия оператора. В демо сообщения никому не отправляются.':'In the live product, this request requires an operator. The demo sends no messages.')
        : (input.lang==='ru'?'Для точного ответа нужны дополнительные сведения об объекте или брони. В демо не вводите личные данные.':'An exact answer requires additional property or booking information. Do not enter personal data in the demo.');
    const response=result({ok:true,reply,action:decision.action,remaining:8-session.count,retryAfterMs:Math.max(0,session.expires-Date.now()),...(isVoice?{transcript:input.text}:{})});
    if (!provided) response.cookies.set(COOKIE,id!,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/api/communication-demo',maxAge:Math.max(0,Math.ceil((session.expires-Date.now())/1000))});
    return response;
  } catch { return result({ok:false,error:'demo_unavailable'},503); } finally {if(reservedVoice)publicVoiceBusy=false;}
}
