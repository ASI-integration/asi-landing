import { NextResponse } from 'next/server';
import { requireCabinetSession } from '@/lib/cabinet/api-auth';
import { resolveOwnerAccountIdForUser } from '@/lib/accounts';
import { getEscalationReviewForAccount } from '@/lib/communication/operator-review';
import { bindIdentity } from '@/lib/communication/identity-binding';
import { loadRelevantGuestMemory } from '@/lib/communication/guest-long-term-memory';
import { resolveTelegramGuestBookingObjectContext, bookingObjectContextToAutopilotFields } from '@/lib/communication/telegram-booking-object-memory';
import { decideCommunicationAutopilotResponse, composeCommunicationAutopilotContextReply } from '@/lib/communication/autopilot';
import { productSaluteConfig, productSttConfigured } from '@/lib/communication/voice/product-salute-config';
import { detectProductTranscriptLanguage, resolveSupportedProductLanguage, UNSUPPORTED_GUEST_LANGUAGE_REPLY } from '@/lib/communication/voice/product-language';
import { transcribeWithConfiguredStt } from '@/lib/communication/voice/stt';
import { synthesizeProductSalute } from '@/lib/communication/voice/product-salute-tts';
import { containsCopyableGuestData } from '@/lib/communication/voice-response-policy';
import { formatVoiceSafeText } from '@/lib/communication/voice/formatter';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const MAX=2*1024*1024;
const inFlight=new Set<string>();
const attempts=new Map<string,{count:number;expires:number}>();
function response(body:object,status=200){return NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});}
async function readAudio(req:Request):Promise<ArrayBuffer|null>{
  if(req.headers.get('content-type')!=='application/octet-stream'||!req.body)return null;
  const reader=req.body.getReader();const parts:Uint8Array[]=[];let total=0;
  try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.length;if(total>MAX)return null;parts.push(r.value);}
    return total?new Uint8Array(Buffer.concat(parts)).buffer:null;
  }catch{return null;}finally{await reader.cancel().catch(()=>undefined);}
}

async function readText(req:Request):Promise<string|null>{
  if(!req.body)return null;
  const reader=req.body.getReader();const parts:Uint8Array[]=[];let total=0;
  try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.length;if(total>4096)return null;parts.push(r.value);}
    const value=JSON.parse(Buffer.concat(parts).toString('utf8'));
    if(!value||typeof value!=='object'||Object.keys(value).some(k=>k!=='text')||typeof value.text!=='string'||!value.text.trim()||value.text.length>1000)return null;
    return value.text.trim();
  }catch{return null;}finally{await reader.cancel().catch(()=>undefined);}
}

/** Owner-only, read-only preview of an existing guest review. No fabricated guest
 * inbound event, no memory writes, outbound send, or Engine calls. */
export async function POST(req:Request,{params}:{params:{reviewId:string}}){
  const auth=await requireCabinetSession();if('error' in auth)return auth.error;
  if(req.headers.get('origin')!==new URL(req.url).origin)return response({ok:false,error:'forbidden'},403);
  let lock:string|undefined;
  try{
    const accountId=await resolveOwnerAccountIdForUser(auth.session.userId);
    if(!accountId)return response({ok:false,error:'forbidden'},403);
    const review=getEscalationReviewForAccount(params.reviewId,accountId);
    if(!review)return response({ok:false,error:'not_found'},404);
    const actor=review.targetId,guestId=review.source?.guest_id;
    if(review.channel!=='telegram'||review.role!=='guest'||typeof guestId!=='string'||!review.propertyId||!review.reservationId||!/^\d{1,15}$/.test(actor)||Number(actor)<=0||review.actorId!==actor)return response({ok:false,error:'verified_guest_required'},409);
    const scope={accountId,authenticatedExternalRef:actor};
    const envelope={channel:'telegram' as const,externalUserId:actor,chatId:actor,receivedAt:new Date()};
    const verify=async()=>{
      if(await resolveOwnerAccountIdForUser(auth.session.userId)!==accountId)return null;
      const current=getEscalationReviewForAccount(params.reviewId,accountId);
      if(!current||current.source?.guest_id!==guestId||current.targetId!==actor||current.propertyId!==review.propertyId||current.reservationId!==review.reservationId)return null;
      const identity=await bindIdentity(envelope,scope);
      return identity.status==='resolved'&&identity.role==='guest'&&identity.reason==='verified_account_channel_binding'&&identity.accountId===accountId&&identity.guestId===guestId&&identity.propertyId===review.propertyId&&identity.reservationId===review.reservationId?identity:null;
    };
    if(!await verify())return response({ok:false,error:'verified_guest_required'},409);
    const isText=req.headers.get('content-type')?.startsWith('application/json')===true;
    if(!isText&&(process.env.VOICE_TRANSCRIPTION_DISABLED==='1'||!productSttConfigured()))return response({ok:false,error:'stt_unavailable'},503);
    if(inFlight.has(accountId)||inFlight.size>=32)return response({ok:false,error:'busy'},429);
    inFlight.add(accountId);lock=accountId;
    const text=isText?await readText(req):null;
    const audio=isText?null:await readAudio(req);
    if(isText?!text:!audio)return response({ok:false,error:isText?'invalid_input':'invalid_audio'},400);
    const now=Date.now();for(const [id,value] of attempts)if(value.expires<=now)attempts.delete(id);
    const prior=attempts.get(accountId);
    if((prior&&prior.count>=8)||(!prior&&attempts.size>=1024))return response({ok:false,error:'preview_limit'},429);
    attempts.set(accountId,{count:(prior?.count??0)+1,expires:prior?.expires??now+8*60*1000});
    const recognized=isText?{ok:true,text:text!,language:detectProductTranscriptLanguage(text!),unsupportedLanguage:false}:await transcribeWithConfiguredStt({audioBuffer:audio!,filename:'preview.audio'});
    if(!recognized.ok||!recognized.text)return response({ok:false,error:'stt_unavailable'},503);
    const transcript=recognized.text;
    const identity=await verify();if(!identity)return response({ok:false,error:'verified_guest_required'},409);
    const detected=resolveSupportedProductLanguage({text:transcript,language:recognized.language,unsupportedLanguage:recognized.unsupportedLanguage});
    if(!detected){
      return response({ok:true,preview:true,transcript,reply:UNSUPPORTED_GUEST_LANGUAGE_REPLY,action:'needs_context'});
    }
    const lang=detected;
    const booking=await resolveTelegramGuestBookingObjectContext({telegram_chat_id:Number(actor),verifiedIdentity:identity});
    if(!booking.booking_resolved||!booking.property_resolved||!booking.access_verified)return response({ok:false,error:'verified_guest_required'},409);
    const memory=await loadRelevantGuestMemory({accountId,guestId,propertyId:review.propertyId,reservationId:review.reservationId,reservationSource:'telegram',requestText:transcript});
    if(!memory)return response({ok:false,error:'guest_memory_unavailable'},409);
    const fields=bookingObjectContextToAutopilotFields(booking);
    // Preview only non-secret object context; do not voice codes, addresses or credentials.
    const object=fields.object?{id:fields.object.id,name:fields.object.name,parkingText:fields.object.parkingText,trashBinsLocation:fields.object.trashBinsLocation,wasteDisposalText:fields.object.wasteDisposalText,babyCribAvailable:fields.object.babyCribAvailable,babyCribNote:fields.object.babyCribNote,houseRules:fields.object.houseRules,knowledgeStatus:fields.object.knowledgeStatus}:undefined;
    const candidate=decideCommunicationAutopilotResponse({channel:'telegram',messageText:transcript,context:{session:{language:lang},booking:fields.booking,object,bookingVerified:fields.bookingVerified,propertyResolved:fields.propertyResolved}});
    const decision=candidate.metadata.urgent?{...candidate,action:'escalate' as const}:candidate;
    const reply=decision.action==='escalate'?(lang==='en'?'This request requires an operator. Nothing was sent in preview mode.':'Этот запрос требует решения оператора. В режиме проверки ничего не отправлено.'):composeCommunicationAutopilotContextReply({decision,lang});
    let voice:string|undefined;
    if(!isText&&process.env.VOICE_REPLY_ENABLED==='1'&&decision.action==='auto_reply'&&lang==='ru'&&memory?.preferredCommunicationMode!=='text'&&productSaluteConfig()&&!containsCopyableGuestData(reply)&&await verify()){
      try{voice=Buffer.from(await synthesizeProductSalute(formatVoiceSafeText(reply))).toString('base64');}catch{/* preserve text */}
    }
    if(!await verify())return response({ok:false,error:'verified_guest_required'},409);
    return response({ok:true,preview:true,transcript,reply,action:decision.action,...(voice?{audioBase64:voice}:{})});
  }catch{return response({ok:false,error:'voice_preview_unavailable'},503);}finally{if(lock)inFlight.delete(lock);}
}
