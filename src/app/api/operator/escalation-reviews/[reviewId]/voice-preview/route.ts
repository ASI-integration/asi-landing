import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { resolveCabinetProductVoice } from '@/lib/communication/voice/cabinet-product-voice';
import { transcribeProductCloudWhisper } from '@/lib/communication/voice/product-cloud-whisper-stt';
import { synthesizeProductGuestReplyOrText } from '@/lib/communication/voice/product-salute-tts';
import { containsCopyableGuestData } from '@/lib/communication/voice-response-policy';
import { formatVoiceSafeText } from '@/lib/communication/voice/formatter';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { resolveOwnerAccountIdForUser } from '@/lib/accounts';
import { getEscalationReviewForAccount } from '@/lib/communication/operator-review';
import { bindIdentity } from '@/lib/communication/identity-binding';
import { loadRelevantGuestMemory } from '@/lib/communication/guest-long-term-memory';
import { resolveTelegramGuestBookingObjectContext, bookingObjectContextToAutopilotFields } from '@/lib/communication/telegram-booking-object-memory';
import { decideCommunicationAutopilotResponse, composeCommunicationAutopilotContextReply } from '@/lib/communication/autopilot';
import { detectProductTranscriptLanguage, resolveSupportedProductLanguage, UNSUPPORTED_GUEST_LANGUAGE_REPLY } from '@/lib/communication/voice/product-language';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const inFlight=new Set<string>();
const attempts=new Map<string,{count:number;expires:number}>();
function response(body:object,status=200){return NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});}
// Bound the entire read, not each individual chunk. Cancellation is not
// awaited: an underlying producer may never acknowledge reader.cancel().
async function readBounded(req:Request,max:number):Promise<Buffer|null>{
  if(!req.body||req.signal.aborted)return null;
  const reader=req.body.getReader(),parts:Uint8Array[]=[];
  let total=0,timer:ReturnType<typeof setTimeout>|undefined;
  let abort:()=>void=()=>{};
  const stop=new Promise<null>(resolve=>{
    abort=()=>resolve(null);
    req.signal.addEventListener('abort',abort,{once:true});
    timer=setTimeout(abort,10000);
    if(req.signal.aborted)abort();
  });
  const consume=async()=>{
    for(;;){const r=await reader.read();if(r.done)break;
      total+=r.value.byteLength;if(total>max)return null;parts.push(r.value);}
    return Buffer.concat(parts,total);
  };
  try{return await Promise.race([consume(),stop]);}
  catch{return null;}
  finally{clearTimeout(timer);req.signal.removeEventListener('abort',abort);void reader.cancel().catch(()=>undefined);}
}
async function readText(req:Request):Promise<string|null>{
  const bytes=await readBounded(req,4096);if(!bytes)return null;
  try{
    const value=JSON.parse(bytes.toString('utf8'));
    if(!value||typeof value!=='object'||Object.keys(value).some(k=>k!=='text')||typeof value.text!=='string'||!value.text.trim()||value.text.length>1000)return null;
    return value.text.trim();
  }catch{return null;}
}
async function readAudio(req:Request):Promise<ArrayBuffer|null>{
  const bytes=await readBounded(req,2*1024*1024);
  return bytes?.length?new Uint8Array(bytes).buffer:null;
}
const voiceUnavailable=()=>response({ok:false,error:'voice_finance_unavailable',textPreviewAvailable:true,
  reply:'Голосовой режим недоступен. Введите вопрос текстом. / Voice preview is unavailable. Please enter the question as text.'},503);

/** Owner-only, read-only preview of an existing guest review. No fabricated guest
 * inbound event, no memory writes, outbound send, or Engine calls. */
export async function POST(req:Request,{params:pendingParams}:{params:Promise<{reviewId:string}>}){
  const auth=await requireCabinetSession();if('error' in auth)return auth.error;
  if(req.headers.get('origin')!==new URL(req.url).origin)return response({ok:false,error:'forbidden'},403);
  let lock:string|undefined;
  try{
    const accountId=await resolveOwnerAccountIdForUser(auth.session.userId);
    if(!accountId)return response({ok:false,error:'forbidden'},403);
    const params = await pendingParams;
    const review=getEscalationReviewForAccount(params.reviewId,accountId);
    if(!review)return response({ok:false,error:'not_found'},404);
    const actor=review.targetId,guestId=review.source?.guest_id;
    if(review.channel!=='telegram'||review.role!=='guest'||typeof guestId!=='string'||!review.propertyId||!review.reservationId||!/^\d{1,15}$/.test(actor)||Number(actor)<=0||review.actorId!==actor)return response({ok:false,error:'verified_guest_required'},409);
    const scope={accountId,authenticatedExternalRef:actor};
    const envelope={channel:'telegram' as const,externalUserId:actor,chatId:actor,receivedAt:new Date()};
    const verify=async()=>{
      if(await resolveOwnerAccountIdForUser(auth.session.userId)!==accountId)return null;
      const current=getEscalationReviewForAccount(params.reviewId,accountId);
      if(!current||current.accountId!==accountId||current.channel!=='telegram'||current.role!=='guest'||current.actorId!==actor||current.source?.guest_id!==guestId||current.targetId!==actor||current.propertyId!==review.propertyId||current.reservationId!==review.reservationId)return null;
      const identity=await bindIdentity(envelope,scope);
      return identity.status==='resolved'&&identity.role==='guest'&&identity.reason==='verified_account_channel_binding'&&identity.accountId===accountId&&identity.guestId===guestId&&identity.propertyId===review.propertyId&&identity.reservationId===review.reservationId?identity:null;
    };
    if(!await verify())return response({ok:false,error:'verified_guest_required'},409);
    const media=req.headers.get('content-type')?.split(';')[0].trim();
    const isText=media==='application/json';
    if(!isText&&!['application/octet-stream','audio/wav','audio/ogg','audio/webm'].includes(media??''))return response({ok:false,error:'invalid_input'},400);
    if(inFlight.has(accountId)||inFlight.size>=32)return response({ok:false,error:'busy'},429);
    inFlight.add(accountId);lock=accountId;
    const now=Date.now();for(const [id,value] of attempts)if(value.expires<=now)attempts.delete(id);
    const prior=attempts.get(accountId);
    if((prior&&prior.count>=8)||(!prior&&attempts.size>=1024))return response({ok:false,error:'preview_limit'},429);
    attempts.set(accountId,{count:(prior?.count??0)+1,expires:prior?.expires??now+8*60*1000});
    const guest={accountId,guestId,propertyId:review.propertyId,reservationId:review.reservationId,channel:'telegram' as const,authenticatedExternalRef:actor};
    const verifyContext=async()=>{
      if(req.signal.aborted)return false;
      const current=await verify();
      if(!current)return false;
      const booking=await resolveTelegramGuestBookingObjectContext({telegram_chat_id:Number(actor),verifiedIdentity:current});
      return booking.booking_resolved&&booking.property_resolved&&booking.access_verified;
    };
    let transcript:string;
    let recognized:{language?:ReturnType<typeof detectProductTranscriptLanguage>;unsupportedLanguage?:boolean};
    let voiceInputHash:string|undefined;
    if(isText){
      const text=await readText(req);
      if(!text)return response({ok:false,error:'invalid_input'},400);
      transcript=text;recognized={language:detectProductTranscriptLanguage(text),unsupportedLanguage:false};
    }else{
      // Do not decode audio or contact a provider for old/unbound sessions.
      if(process.env.COMM_CABINET_PRODUCT_VOICE_ENABLED!=='1')return voiceUnavailable();
      const audio=await readAudio(req);if(!audio)return response({ok:false,error:'invalid_audio'},400);
      voiceInputHash=createHash('sha256').update(Buffer.from(audio)).digest('hex');
      const finance=await resolveCabinetProductVoice({guest,reviewId:params.reviewId,operation:'stt',contentHash:voiceInputHash,verifyContext,signal:req.signal});
      if(!finance)return voiceUnavailable();
      try{
        const result=await transcribeProductCloudWhisper(audio,finance);
        if(!result.text)return voiceUnavailable();
        transcript=result.text;recognized=result;
      }catch{return voiceUnavailable();}
    }
    const identity=await verify();if(!identity)return response({ok:false,error:'verified_guest_required'},409);
    const booking=await resolveTelegramGuestBookingObjectContext({telegram_chat_id:Number(actor),verifiedIdentity:identity});
    if(!booking.booking_resolved||!booking.property_resolved||!booking.access_verified)return response({ok:false,error:'verified_guest_required'},409);
    const detected=resolveSupportedProductLanguage({text:transcript,language:recognized.language,unsupportedLanguage:recognized.unsupportedLanguage});
    if(!detected){
      return response({ok:true,preview:true,transcript,reply:UNSUPPORTED_GUEST_LANGUAGE_REPLY,action:'needs_context'});
    }
    const lang=detected;
    const memory=await loadRelevantGuestMemory({accountId,guestId,propertyId:review.propertyId,reservationId:review.reservationId,reservationSource:'telegram',requestText:transcript});
    if(!memory)return response({ok:false,error:'guest_memory_unavailable'},409);
    const fields=bookingObjectContextToAutopilotFields(booking);
    // Preview only non-secret object context; do not voice codes, addresses or credentials.
    const object=fields.object?{id:fields.object.id,name:fields.object.name,parkingText:fields.object.parkingText,trashBinsLocation:fields.object.trashBinsLocation,wasteDisposalText:fields.object.wasteDisposalText,babyCribAvailable:fields.object.babyCribAvailable,babyCribNote:fields.object.babyCribNote,houseRules:fields.object.houseRules,knowledgeStatus:fields.object.knowledgeStatus}:undefined;
    const candidate=decideCommunicationAutopilotResponse({channel:'telegram',messageText:transcript,context:{session:{language:lang},booking:fields.booking,object,bookingVerified:fields.bookingVerified,propertyResolved:fields.propertyResolved}});
    const decision=candidate.metadata.urgent?{...candidate,action:'escalate' as const}:candidate;
    const reply=decision.action==='escalate'?(lang==='en'?'This request requires an operator. Nothing was sent in preview mode.':'Этот запрос требует решения оператора. В режиме проверки ничего не отправлено.'):composeCommunicationAutopilotContextReply({decision,lang});
    if(!await verify())return response({ok:false,error:'verified_guest_required'},409);
    let audioBase64:string|undefined;
    // Explicit voice-preview intent only. Old sessions, English, text-only
    // preference, sensitive replies or exhausted TTS quota preserve the text.
    if(!req.signal.aborted&&(!isText||req.headers.get('x-asi-voice-preview')==='1')&&lang==='ru'&&
       memory.preferredCommunicationMode==='voice'&&decision.action!=='escalate'&&
       !containsCopyableGuestData(reply)){
      const spoken=formatVoiceSafeText(reply);
      if(spoken&&!containsCopyableGuestData(spoken)){
        const contentHash=createHash('sha256').update(JSON.stringify([voiceInputHash??transcript,spoken])).digest('hex');
        try{
          const finance=await resolveCabinetProductVoice({guest,reviewId:params.reviewId,operation:'tts',contentHash,verifyContext,signal:req.signal});
          if(finance){
            const result=await synthesizeProductGuestReplyOrText(spoken,'ru',finance);
            if(result.audio)audioBase64=Buffer.from(result.audio).toString('base64');
          }
        }catch{/* Optional audio failed. Preserve the verified text; never retry. */}
      }
    }
    if(!await verifyContext())return response({ok:false,error:'verified_guest_required'},409);
    return response({ok:true,preview:true,transcript,reply,action:decision.action,...(audioBase64?{audioBase64}:{})});
  }catch{return response({ok:false,error:'voice_preview_unavailable'},503);}finally{if(lock)inFlight.delete(lock);}
}
