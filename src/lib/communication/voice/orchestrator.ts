import { randomUUID } from 'crypto';
import { ProcessOutcome, type InboundMessageEnvelope, type ProcessResult } from '../types';
import { processMessage } from '../orchestrator';
import { formatVoiceSafeText } from './formatter';
import { getOrCreateVoiceSession, updateVoiceSession } from './session-store';
import { transitionVoiceState } from './state-machine';
import type { VoiceInput, VoiceOutput, VoiceTurn, VoiceSession } from './types';

function nowIso(): string {
  return new Date().toISOString();
}

function stableUpdateId(): number {
  // Good enough for dev harness and idempotency fallback when no provider ids exist.
  return Date.now();
}

function toUpdateId(input: VoiceInput): number {
  const raw = input.providerUpdateId;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n)) return n;
  }
  return stableUpdateId();
}

function toEnvelope(input: VoiceInput, voiceSession: VoiceSession, voiceTurnId: string): InboundMessageEnvelope {
  return {
    channel: input.channel,
    externalUserId: input.actorId ?? `voice:${voiceSession.voiceSessionId}`,
    chatId: input.actorId ?? voiceSession.voiceSessionId,
    messageText: input.transcript,
    receivedAt: new Date(),
    update_id: toUpdateId(input),
    metadata: {
      ...(input.providerMessageId ? { providerMessageId: input.providerMessageId } : {}),
      ...(input.externalMessageId ? { externalMessageId: input.externalMessageId } : {}),
      voice: {
        voiceSessionId: voiceSession.voiceSessionId,
        voiceTurnId,
        channel: input.channel,
        actorId: input.actorId ?? null,
        transcriptConfidence: input.transcriptConfidence ?? null,
        audioRef: input.audioRef ?? null,
        providerMediaId: input.providerMediaId ?? null,
        providerMessageId: input.providerMessageId ?? null,
        language: input.language ?? null,
      } satisfies Record<string, unknown>,
    },
  };
}

function buildVoiceOutput(params: {
  mode: VoiceOutput['mode'];
  text: string;
  shouldEndTurn: boolean;
  shouldEscalate: boolean;
}): VoiceOutput {
  return {
    mode: params.mode,
    text: formatVoiceSafeText(params.text),
    shouldEndTurn: params.shouldEndTurn,
    shouldEscalate: params.shouldEscalate,
  };
}

function inferModeFromReply(replyText: string, brainScenario?: string): VoiceOutput['mode'] {
  // Prefer explicit clarify for known clarify flows (scenario engine uses that action).
  const t = replyText.toLowerCase();
  if (t.includes('?')) return 'clarify';
  if (brainScenario && ['payment_issue', 'complaint_conflict'].includes(brainScenario)) return 'handoff';
  return 'speak';
}

export async function handleVoiceTranscript(input: VoiceInput): Promise<{
  session: VoiceSession;
  turn: VoiceTurn;
  brain: ProcessResult;
  output: VoiceOutput;
}> {
  const baseSession = getOrCreateVoiceSession({ channel: input.channel, actorId: input.actorId });

  const started = updateVoiceSession(baseSession.voiceSessionId, {
    state: transitionVoiceState(baseSession.state, 'processing'),
    lastTranscript: input.transcript,
  });

  const voiceTurnId = randomUUID();
  const envelope = toEnvelope(input, started, voiceTurnId);

  let brain: ProcessResult;
  try {
    brain = await processMessage(envelope);
  } catch (err) {
    const failed = updateVoiceSession(started.voiceSessionId, {
      state: transitionVoiceState('processing', 'failed'),
    });
    const turn: VoiceTurn = {
      voiceTurnId,
      voiceSessionId: failed.voiceSessionId,
      channel: input.channel,
      actorId: input.actorId,
      input,
      stateBefore: baseSession.state,
      stateAfter: failed.state,
      createdAt: nowIso(),
    };
    const output = buildVoiceOutput({
      mode: 'handoff',
      text: 'Sorry — something went wrong. I’m passing this to a person to review.',
      shouldEndTurn: true,
      shouldEscalate: true,
    });
    return { session: failed, turn: { ...turn, output }, brain: { outcome: ProcessOutcome.Error }, output };
  }

  const replyText = String(brain.reply ?? '').trim();
  const didEscalate = Boolean(brain.escalation);

  const nextState = didEscalate
    ? transitionVoiceState('processing', 'handoff')
    : transitionVoiceState('processing', 'awaiting_user');

  const updated = updateVoiceSession(started.voiceSessionId, {
    state: nextState,
  });

  const mode = didEscalate ? 'handoff' : inferModeFromReply(replyText, updated.lastDecisionScenario);

  const output: VoiceOutput = didEscalate
    ? buildVoiceOutput({
        mode,
        text: replyText || "Thanks — I’m handing this to our team and we’ll get back to you shortly.",
        shouldEndTurn: true,
        shouldEscalate: true,
      })
    : buildVoiceOutput({
        mode,
        text: replyText || 'Okay.',
        shouldEndTurn: true,
        shouldEscalate: false,
      });

  if (brain.voiceTextOnly) output.textOnly = true;

  const turn: VoiceTurn = {
    voiceTurnId,
    voiceSessionId: updated.voiceSessionId,
    channel: input.channel,
    actorId: input.actorId,
    input,
    output,
    stateBefore: baseSession.state,
    stateAfter: updated.state,
    createdAt: nowIso(),
  };

  return { session: updated, turn, brain, output };
}


import {bindIdentity,type VerifiedInboundScope} from '../identity-binding';
import {sha256Base64Url} from '../reliability';
import {createPostgresAuthorizeOnce,createPostgresVerifyGuestBinding,type AcquireFinanceConnection,type GuestFinanceBinding} from './comm-finance-postgres';
import {createPostgresClaimedExecutor} from './comm-finance-dispatch-claim';
import {createGlobalFencedDispatch,type AuthoritativeExecutor} from './global-fenced-dispatch';
import {transcribeAdmittedSegment,synthesizeAdmittedRussianReply,type AdmittedDialogueScope,type AdmittedDialogueDependencies} from './admitted-voice-dialogue';

/** Trusted entry candidate for an already authenticated, durably owned private
 * Telegram receipt. Not a public route. Server supplies the existing Engine
 * executor and authoritative receipt/engagement checks; never read from body.
 * Audio is already normalized PCM16 mono 16kHz, not a downloaded media URL.
 * Text is delivered by processMessage. Returned WAV is optional companion
 * audio for the same authenticated recipient; this does not send it.
 */
export type ProtectedTelegramVoiceResult =
  | {status:'denied';reason:string}
  | {status:'processed';brain:ProcessResult;audio?:Uint8Array;voiceReason?:string};
export async function handleProtectedTelegramAudio(input:Readonly<{
  account:VerifiedInboundScope;actor:string;updateId:number;receivedAt:Date;pcm:Uint8Array;
  scope:AdmittedDialogueScope;responseMode:'text'|'voice';
}>,runtime:Readonly<{
  acquireAuthorizer:AcquireFinanceConnection;acquireExecutor:AcquireFinanceConnection;
  executeGlobal:AuthoritativeExecutor;readEngineHold:AdmittedDialogueDependencies['readEngineHold'];
  permitStage:AdmittedDialogueDependencies['permitStage'];
  // Must independently validate ownership of the exact durable receipt and
  // current reservation; true does not mean merely that an ID was provided.
  verifyOwnedReceipt:(binding:GuestFinanceBinding)=>Promise<boolean>;
}>):Promise<ProtectedTelegramVoiceResult>{
  const deny=(reason:string):ProtectedTelegramVoiceResult=>({status:'denied',reason});
  if(!input||!runtime||!input.account||typeof input.actor!=='string'||
     !/^[1-9][0-9]{0,15}$/.test(input.actor)||!Number.isSafeInteger(Number(input.actor))||
     input.actor!==input.account.authenticatedExternalRef||!Number.isSafeInteger(input.updateId)||input.updateId<0||
     !(input.receivedAt instanceof Date)||!Number.isFinite(input.receivedAt.getTime())||
     !(input.pcm instanceof Uint8Array)||input.pcm.byteLength<2||input.pcm.byteLength>640000||input.pcm.byteLength%2||
     !input.scope||input.scope.verifiedReservation!==true||input.scope.audioConsent!==true||
     input.scope.llm?.provider!=='deepseek'||input.scope.llm.model!=='deepseek-flash'||
     input.scope.stt?.provider!=='yandex'||input.scope.stt.model!=='speechkit-v1-general-ru'||
     !input.scope.stt.rateId||!input.scope.llm.rateId||!['regular','service_reserve','emergency_reserve'].includes(input.scope.purpose)||
     !['text','voice'].includes(input.responseMode))return deny('invalid_voice_scope_or_unapproved_stt');
  const scope=Object.freeze({...input.scope,llm:Object.freeze({...input.scope.llm}),stt:Object.freeze({...input.scope.stt})});
  const account=Object.freeze({...input.account}),actor=input.actor,updateId=input.updateId,receivedAt=new Date(input.receivedAt.getTime());
  const pcm=new Uint8Array(input.pcm),responseMode=input.responseMode;
  const {acquireAuthorizer,acquireExecutor,executeGlobal,readEngineHold,permitStage,verifyOwnedReceipt}=runtime;
  if(![acquireAuthorizer,acquireExecutor,executeGlobal,readEngineHold,permitStage,verifyOwnedReceipt].every(fn=>typeof fn==='function'))return deny('runtime_unavailable');
  const envelope:InboundMessageEnvelope={channel:'telegram',chatId:actor,externalUserId:actor,update_id:updateId,receivedAt,messageText:''};
  try{
    const i=await bindIdentity(envelope,account);
    if(i.reason!=='verified_account_channel_binding'||i.status!=='resolved'||i.role!=='guest'||i.entityType!=='reservation'||
       i.accountId!==account.accountId||!i.guestId||!i.propertyId||!i.reservationId)return deny('identity_unavailable');
    const binding:GuestFinanceBinding=Object.freeze({sessionId:scope.sessionId,accountId:i.accountId,guestId:i.guestId,
      propertyId:i.propertyId,reservationId:i.reservationId,channel:'telegram',authenticatedExternalRef:actor,updateId});
    const key=sha256Base64Url(JSON.stringify([binding.accountId,binding.guestId,binding.propertyId,binding.reservationId,binding.channel,actor,updateId]));
    const verifyDb=createPostgresVerifyGuestBinding(acquireAuthorizer);
    // Refuse a changed identity (including booking) at every subsequent stage.
    const current=async(b:GuestFinanceBinding):Promise<boolean>=>{
      if(Object.keys(binding).some(k=>binding[k as keyof GuestFinanceBinding]!==b[k as keyof GuestFinanceBinding]))return false;
      if(await verifyOwnedReceipt(binding)!==true||await verifyDb(binding)!==true)return false;
      const live=await bindIdentity(envelope,account);
      return live.reason==='verified_account_channel_binding'&&live.status==='resolved'&&live.role==='guest'&&live.entityType==='reservation'&&
        live.accountId===binding.accountId&&live.guestId===binding.guestId&&live.propertyId===binding.propertyId&&live.reservationId===binding.reservationId;
    };
    if(!await current(binding))return deny('binding_unavailable');
    const deps:AdmittedDialogueDependencies={
      readEngineHold,authorizeOnce:createPostgresAuthorizeOnce(acquireAuthorizer),
      dispatchOnce:createGlobalFencedDispatch(createPostgresClaimedExecutor(acquireExecutor,executeGlobal)),
      async permitStage(stage){
        return stage.sessionId===binding.sessionId&&stage.turnKey===key&&
          await current(binding)===true&&await permitStage(stage)===true;
      },
    };
    const transcript=await transcribeAdmittedSegment(scope,key,pcm,deps,'ru',responseMode);
    if(transcript.status!=='transcribed')return deny(transcript.reason);
    if(transcript.language?.language!=='ru'||!await current(binding))return deny('language_or_binding_unavailable');
    const brain=await processMessage({...envelope,messageText:transcript.text},account,{
      scope,language:'ru',inputMode:'voice',dependencies:deps,verifyFinanceBinding:current,
    });
    if(responseMode==='text'||brain.outcome!==ProcessOutcome.Replied||brain.escalation||brain.voiceTextOnly||!brain.reply)
      return {status:'processed',brain};
    // After text delivery, even a failed binding check must preserve the
    // observed text outcome and never suggest resending the turn.
    try{
      const audio=await synthesizeAdmittedRussianReply(scope,key,brain.reply,deps,'voice');
      if(audio.status!=='audio')return {status:'processed',brain,voiceReason:audio.status==='text_only'?audio.reason:'voice_unavailable'};
      if(!await current(binding))return {status:'processed',brain,voiceReason:'binding_revoked_before_audio_release'};
      return {status:'processed',brain,audio:audio.audio};
    }catch{return {status:'processed',brain,voiceReason:'voice_unknown_no_replay'};}
  }catch{return deny('protected_voice_unknown_no_replay');}
}
