import { prepareRuntimeKnowledgeReply, KNOWLEDGE_REVIEW_REPLY_RU, requestedCommunicationFacts, shouldDeferTelegramWifiToVerifiedAutopilot } from './knowledge-boundary';
import { requestOperatorHandoff } from './handoff-lock';
import type { ChannelAdapter } from './channels/base';
import { recordCommunicationAutopilotTurn } from './communication-autopilot-crm';
import { isCommunicationAutopilotEnabled } from './communication-autopilot-settings';
import {
  autopilotSessionFromCollectedData,
  patchAutopilotSessionCollectedData,
} from './communication-autopilot-session';
import {
  buildAutopilotSessionPatch,
  detectOperationalLanguage,
  isExplicitOperationalLanguageSwitch,
  runCommunicationAutopilotV1,
} from './communication-autopilot-v1';
import { logCommAgentMetrics } from './comm-agent-metrics';
import { loadAutonomousSession, patchAutonomousSessionCollectedData } from './conversation-session-store';
import { getGroundedKnowledge } from './knowledge';
import { classifyKnowledgeTopic, requiresAutopilotOperatorEscalation } from './knowledge-resolver';
import { resolveTelegramGuestBookingObjectContext } from './telegram-booking-object-memory';
import { buildOperatorEscalationDetail } from './guest-communication-brain';
import { loadRelevantGuestMemory } from './guest-long-term-memory';
import type { CommunicationIdentityRoutingDecision } from './communication-identity-routing';
import { buildVoiceOutboundMetadata } from './voice-outbound';
import { SessionStatus, transitionSessionStatus } from './session-status';
import { MessageCategory, ProcessOutcome, type IdentityResolution, type InboundMessageEnvelope, type ProcessResult } from './types';

type AutopilotV1OrchestratorInput = {
  suppressLegacyVoice?: boolean;
  memoryBinding?: {channel:string;authenticatedExternalRef:string};
  text: string;
  chatId: number;
  update_id: number;
  envelope: InboundMessageEnvelope;
  identity: IdentityResolution;
  senderRoute: CommunicationIdentityRoutingDecision;
  adapter: ChannelAdapter;
  commContext: {
    reservation: {
      propertyId?: string | null;
    };
  };
  transportEventMeta: Record<string, unknown>;
  sessionId: string;
  guestIdentity: string | null;
  conversationSummary: string | null;
  persistEscalationReview: (params: {
    reason: string;
    escalationSummary: string;
    confidence?: number;
    suggestedReply?: string;
    detail?: string;
    source?: Record<string, unknown>;
  }) => void;
  resolveOutboundTargetId: (
    envelope: InboundMessageEnvelope,
    guestId: string | null | undefined,
  ) => string | number | null;
  withAwaitCheckpoint: <T>(
    label: string,
    fn: () => Promise<T>,
    meta: Record<string, unknown>,
    timeoutMs: number,
  ) => Promise<T>;
};

function isClearlyHarmlessTravelSmallTalk(messageText: string): boolean {
  const text = String(messageText ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return false;
  const travelOrFatigue =
    /устал|вымот|отдохн|поспать|хочу спать|самолет|перелет|поезд|с дороги|добрал|прилетел|приехал|приехали/.test(text);
  if (!travelOrFatigue) return false;
  const operationalOrSensitive =
    /замок|двер|не могу (?:войти|попасть)|слом|не работ|пожар|дым|газ|протеч|затоп|опасн|угроз|жалоб|недовол|плохой сервис|грязн|возврат|деньг|оплат|скидк|отмен.*брон|измен.*брон|конфликт|претензи|полици|юрист|закон/.test(text);
  return !operationalOrSensitive;
}

export function shouldPreferCommunicationAutopilotV1(
  messageText: string,
  session?: ReturnType<typeof autopilotSessionFromCollectedData>,
): boolean {
  const text = String(messageText ?? '').trim();
  if (!text) return false;
  if (isClearlyHarmlessTravelSmallTalk(text)) return false;
  if (requiresAutopilotOperatorEscalation(text)) return true;
  if (isExplicitOperationalLanguageSwitch(text)) return true;
  if (classifyKnowledgeTopic(text) !== 'unknown') return true;
  if (session?.requested_missing_field === 'booking_reference') {
    return /^(?=.{4,40}$)(?=.*\d)[A-ZА-Я0-9][A-ZА-Я0-9._/-]*$/i.test(text);
  }
  if (session?.requested_missing_field === 'requested_time') {
    return /^(?:до\s+|к\s+|until\s+|at\s+)?(?:[01]?\d|2[0-3])(?::[0-5]\d)?$/i.test(text);
  }
  return false;
}

function voiceResponseModeForAutopilot(action: 'auto_reply' | 'clarification' | 'operator_handoff'): string {
  if (action === 'operator_handoff') return 'operator_escalation';
  if (action === 'clarification') return 'ask_clarifying_question';
  return 'answer_from_property';
}

function voiceIntentForAutopilot(topic: string): string {
  if (topic === 'house_rules' || topic === 'pets') return 'guest_rules_question';
  if (
    topic === 'checkin_time' ||
    topic === 'checkout_time' ||
    topic === 'checkin_instructions' ||
    topic === 'keys'
  ) {
    return 'guest_checkin';
  }
  return 'guest_property_question';
}

export function shouldSkipAutopilotV1KnowledgeBoundary(message: string, channel: string): boolean {
  if (shouldDeferTelegramWifiToVerifiedAutopilot(message, channel)) return true;
  if (channel !== 'telegram') return false;

  // Mixed fact requests still stay behind the provenance boundary; V1 only owns
  // a single operational/fact turn at a time here.
  const requested = requestedCommunicationFacts(message);
  // A crib's availability is a property fact, not an instruction or
  // context-free operational policy. Use the independent provenance review.
  if (requested.includes('baby_crib') || requested.length > 1) return false;

  // Telegram operational turns that V1 can classify safely must reach the verified
  // booking/object path instead of being swallowed by the legacy generic knowledge
  // review. V1 remains fail-closed: access secrets require booking verification,
  // missing property facts ask one clarification, and sensitive actions hand off.
  if (shouldPreferCommunicationAutopilotV1(message)) return true;

  const normalized = String(message ?? '').toLowerCase().replace(/ё/g, 'е');
  const explicitOperatorRequest =
    /(?:позов|подключ|нужен|нужна|хочу|дайте|перевед).{0,32}(?:жив(?:ого|ой)\s+)?(?:оператор|менеджер|человек)|(?:оператор|менеджер).{0,24}(?:позов|подключ|нужен|нужна|хочу)/i.test(normalized);
  if (explicitOperatorRequest) return true;

  // Payment failure is an operational policy turn, not a request for a factual
  // deposit/payment value. Let the canonical guest path clarify or hand off.
  return /(?:оплат|платеж|платёж).{0,32}(?:не\s+прош|ошиб|отклон|не\s+получ)|(?:payment|card).{0,32}(?:failed|declined|not\s+go\s+through)/i.test(normalized);
}

export async function tryCommunicationAutopilotV1OrchestratorTurn(
  input: AutopilotV1OrchestratorInput,
): Promise<ProcessResult | null> {
  const sessionCollectedData = loadAutonomousSession(input.chatId)?.collected_data ?? {};
  const sessionMemory = autopilotSessionFromCollectedData(sessionCollectedData);
  if (!shouldPreferCommunicationAutopilotV1(input.text, sessionMemory)) return null;

  // This entrypoint can also be called independently of the main orchestrator.
  // Legacy session/passport/template strings are not evidence, including follow-ups.
  // Telegram-only Wi-Fi, parking, and check-in-time requests must reach the booking/object path below.
  // Wi-Fi disclosure still stays fail-closed because that path checks booking verification.
  const deferVerifiedPropertyFactToAutopilot =
    shouldSkipAutopilotV1KnowledgeBoundary(input.text, input.envelope.channel);
  const prepared = deferVerifiedPropertyFactToAutopilot
    ? null
    : await prepareRuntimeKnowledgeReply({
        message: input.text, coverUnclassified: true, channel: input.envelope.channel,
        chatId: input.chatId, ru: true,
        propertyId: input.identity.propertyId, reservationId: input.identity.reservationId,
        accountId: input.identity.accountId, guestId: input.identity.guestId,
      });
  if (prepared) {
    const target = input.resolveOutboundTargetId(input.envelope, input.identity.guestId);
    if (!target) return { outcome: ProcessOutcome.Error, update_id: input.update_id, chat_id: input.chatId };
    requestOperatorHandoff({
      accountId: prepared.result.scope?.accountId ?? (input.identity.status === 'resolved' ? input.identity.accountId : undefined), propertyId: prepared.result.scope?.propertyId,
      sessionId: input.sessionId, channel: input.envelope.channel, targetId: String(target),
      actorId: input.guestIdentity ?? undefined, role: 'guest',
      escalationReason: 'communication_knowledge_review', detail: prepared.summary,
      suggestedReply: prepared.reviewRequired ? undefined : prepared.text,
      source: { route: 'communication_knowledge', needs_operator: true },
    });
    await transitionSessionStatus(input.chatId, SessionStatus.OperatorReviewRequired);
    const sent = await input.adapter.sendMessage(String(target), KNOWLEDGE_REVIEW_REPLY_RU, {
      reply_handler: 'orchestrator:knowledge_review', needs_operator: true,
    });
    return { outcome: sent ? ProcessOutcome.Replied : ProcessOutcome.Error,
      update_id: input.update_id, chat_id: input.chatId, reply: KNOWLEDGE_REVIEW_REPLY_RU };
  }

  const bookingObjectCtx = await input.withAwaitCheckpoint(
    'memory/booking_object.resolve.await',
    () =>
      resolveTelegramGuestBookingObjectContext({
        telegram_chat_id: input.chatId,
        text: input.text,
      }),
    { chat_id: input.chatId },
    15_000,
  );
  const autopilotProperty = bookingObjectCtx.property;
  if (!isCommunicationAutopilotEnabled(autopilotProperty)) return null;

  const propertyId =
    autopilotProperty?.object_id ??
    input.commContext.reservation.propertyId ??
    input.identity.propertyId ??
    null;
  const passport = propertyId ? await getGroundedKnowledge(propertyId) : null;
  const guestMemory = await loadRelevantGuestMemory({
    accountId: input.identity.status === 'resolved' ? input.identity.accountId : null,
    propertyId: input.identity.accountId ? propertyId : null,
    binding: input.memoryBinding,
    ...(input.identity.status === 'resolved' && input.identity.reservationId
      ? {reservationId:input.identity.reservationId,reservationSource:'telegram' as const} : {}),
    guestId: input.identity.status === 'resolved' && input.identity.accountId ? input.identity.guestId : null,
    requestText: input.text,
  });
  const autopilotResult = runCommunicationAutopilotV1({
    messageText: input.text,
    property: autopilotProperty,
    propertyId,
    bookingVerified: bookingObjectCtx.access_verified,
    passport,
    session: sessionMemory,
    guestMemory,
    language: detectOperationalLanguage(input.text, sessionMemory),
  });
  const sessionPatch = buildAutopilotSessionPatch({
    result: autopilotResult,
    messageText: input.text,
    propertyId,
    propertyName: autopilotProperty?.object_name ?? null,
    previous: sessionMemory,
    transport: String(input.transportEventMeta.transport ?? input.envelope.channel),
    bookingReference: bookingObjectCtx.booking?.booking_id ?? null,
  });
  patchAutonomousSessionCollectedData({
    chatId: input.chatId,
    channel: input.envelope.channel,
    set: patchAutopilotSessionCollectedData({
      memory: sessionPatch,
    }),
  });

  const telegramUserId = String(
    input.envelope.metadata?.telegram_user_id ??
      input.envelope.metadata?.telegramUserId ??
      input.envelope.externalUserId ??
      input.chatId,
  );
  await recordCommunicationAutopilotTurn({
    telegramUserId,
    telegramChatId: input.chatId,
    propertyId,
    guestQuestion: input.text,
    result: autopilotResult,
    role: input.senderRoute.senderIdentity,
    ...input.transportEventMeta,
  });
  const transport = String(input.transportEventMeta.transport ?? input.envelope.channel).slice(0, 40);
  const urgency = autopilotResult.intent === 'critical_safety' || autopilotResult.intent === 'urgent_access_problem'
    ? 'critical'
    : autopilotResult.intent === 'legal' || autopilotResult.intent === 'conflict'
      ? 'high'
      : 'normal';
  logCommAgentMetrics({
    channel: input.envelope.channel,
    session_key: input.sessionId,
    intent: autopilotResult.intent,
    confidence: 0.9,
    action: autopilotResult.action === 'operator_handoff'
      ? 'escalate'
      : autopilotResult.action === 'auto_reply'
        ? 'auto_reply'
        : 'ask_clarification',
    source: autopilotResult.memoryUsed ? 'session_continuation' : 'deterministic_mvp',
    memory_used: autopilotResult.memoryUsed,
    booking_resolved: bookingObjectCtx.booking_resolved,
    operator_needed: autopilotResult.needsOperator,
    auto_reply_allowed: autopilotResult.action === 'auto_reply' && !autopilotResult.needsOperator,
    operational_outcome: autopilotResult.needsOperator
      ? 'safety_blocked'
      : autopilotResult.resolved
        ? 'auto_resolved'
        : 'clarification',
    language: autopilotResult.language,
    transport,
    handoff_reason: autopilotResult.escalationReason,
    handoff_urgency: autopilotResult.needsOperator ? urgency : undefined,
    safety_blocked_action: Boolean(autopilotResult.safetyBlockedAction),
  });

  if (autopilotResult.needsOperator) {
    input.persistEscalationReview({
      reason: autopilotResult.escalationReason ?? 'operator_required',
      escalationSummary: `communication_autopilot_v1:${autopilotResult.intent}`,
      confidence: 0.9,
      source: {
        route: 'communication_autopilot_v1',
        session_id: input.sessionId,
        guest_identity: input.guestIdentity,
        channel: input.envelope.channel,
        transport,
        booking_id: bookingObjectCtx.booking?.booking_id ?? null,
        property_id: propertyId,
        latest_guest_request: input.text.slice(0, 800),
        conversation_summary: String(input.conversationSummary ?? input.text).replace(/\s+/g, ' ').slice(0, 800),
        intent: autopilotResult.intent,
        reason: autopilotResult.escalationReason ?? 'operator_required',
        urgency,
        guest_acknowledgement: autopilotResult.replyText,
        what_asi_told_guest: autopilotResult.replyText,
        next_action: 'operator_review_and_reply',
        needs_operator: true,
      },
      detail: buildOperatorEscalationDetail({
        role: input.senderRoute.senderIdentity,
        intent: autopilotResult.intent,
        message: input.text,
        reason: autopilotResult.escalationReason ?? 'Нужна проверка оператора.',
        recommendedStep: autopilotResult.replyText,
      }),
    });
    await input.withAwaitCheckpoint(
      'session.transition.operator_review_required_autopilot_v1',
      () => transitionSessionStatus(input.chatId, SessionStatus.OperatorReviewRequired),
      { chat_id: input.chatId },
      15_000,
    );
  }

  const targetId = input.resolveOutboundTargetId(input.envelope, input.identity.guestId);
  if (!targetId) {
    return { outcome: ProcessOutcome.Error, update_id: input.update_id, chat_id: input.chatId };
  }
  const voiceMetadata = input.suppressLegacyVoice ? {} : buildVoiceOutboundMetadata({
    envelope: input.envelope,
    replyText: autopilotResult.replyText,
    chatId: input.chatId,
    detectedIntent: voiceIntentForAutopilot(autopilotResult.topic),
    domainZone: 'core',
    responseMode: voiceResponseModeForAutopilot(autopilotResult.action),
    role: input.senderRoute.senderIdentity,
    propertyId,
    isUrgent: urgency === 'critical',
    isEscalation: autopilotResult.needsOperator,
  });
  const sent = await input.adapter.sendMessage(String(targetId), autopilotResult.replyText, {
    ...voiceMetadata,
    reply_handler: `orchestrator:communication_autopilot_v1:${autopilotResult.action}`,
    update_id: input.update_id,
    sender_identity: input.senderRoute.senderIdentity,
    communication_autopilot_v1: true,
    autopilot_action: autopilotResult.action,
    autopilot_intent: autopilotResult.intent,
    needs_operator: autopilotResult.needsOperator,
    conversation_resolved: autopilotResult.resolved,
  });
  if (!sent) return { outcome: ProcessOutcome.Error, update_id: input.update_id, chat_id: input.chatId };
  return {
    outcome: ProcessOutcome.Replied,
    update_id: input.update_id,
    chat_id: input.chatId,
    category: MessageCategory.GuestMessage,
    reply: autopilotResult.replyText,
  };
}
