/**
 * Guest emergency engagement decision seam. Inputs must be server-owned,
 * reservation-scoped, validated and cumulative across transports/reconnects.
 * No external actions, paid requests, or delivery claims are made here.
 * A separate durable atomic ledger must reserve all costs before each call.
 */
export const GUEST_ENGAGEMENT_PILOT = {
  regularSeconds: 300,
  unresolvedReserveSeconds: 300,
  emergencyReserveSeconds: 300,
  noProgressTurns: 3,
} as const;

export type IncidentSeverity = 'none' | 'service' | 'urgent_access_or_damage' | 'immediate_safety' | 'uncertain_safety';
export type IncidentProgress = 'actionable' | 'needed_clarification' | 'waiting' | 'repeat' | 'unrelated' | 'unknown';
export type GuestEngagementState = {
  /** Verified guest + reservation + property + account binding. Never a model claim. */
  verifiedScope: boolean;
  /** Counts must survive reconnect, language change, channel change and new incident. */
  regularUsedSeconds: number;
  serviceReserveUsedSeconds: number;
  emergencyUsedSeconds: number;
  requestedActiveSeconds: number;
  incident: {
    severity: IncidentSeverity;
    /** True only when independently confirmed by the guest or trusted operator/system. */
    closureConfirmed: boolean;
    progress: IncidentProgress;
    consecutiveNoProgress: number;
    /** Operator acceptance is not evidence that the underlying problem is resolved. */
    handoffAccepted: boolean;
  };
  stopRequested: boolean;
};
export type GuestSpendSnapshot = {
  healthy: boolean;
  enabled: boolean;
  globalHold: boolean;
  /** Integer micro-units in one accounting currency, from the trusted ledger. */
  maximumNextCallCost: number;
  sessionAvailable: number;
  bookingAvailable: number;
  propertyAvailable: number;
  accountAvailable: number;
  dailyAvailable: number;
  globalAvailable: number;
  emergencyAvailable: number;
};
export type GuestEngagementDecision = {
  action: 'continue_voice' | 'text_only' | 'conclude';
  pool: 'regular' | 'service_reserve' | 'emergency_reserve' | null;
  reason: string;
  mayRequestReservation: boolean;
  /** Request a deduplicated handoff through existing authorized routing. */
  requestHandoff: boolean;
  /** Deterministic, no paid calls. Do not claim a responder was contacted. */
  fallback: 'none' | 'urgent_operator_contact' | 'immediate_safety_guidance' | 'service_text';
  remainingSeconds: number;
};
const counter = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const severities: IncidentSeverity[] = ['none','service','urgent_access_or_damage','immediate_safety','uncertain_safety'];
const progresses: IncidentProgress[] = ['actionable','needed_clarification','waiting','repeat','unrelated','unknown'];

function canRequestSpend(b: GuestSpendSnapshot | null | undefined, emergency: boolean): boolean {
  if (!b || b.healthy !== true || b.enabled !== true || b.globalHold !== false) return false;
  const limits = [b.sessionAvailable,b.bookingAvailable,b.propertyAvailable,b.accountAvailable,b.dailyAvailable,b.globalAvailable,b.emergencyAvailable];
  return counter(b.maximumNextCallCost) && b.maximumNextCallCost > 0 &&
    limits.every(counter) &&
    b.maximumNextCallCost <= Math.min(...(emergency ? limits : limits.slice(0,6)));
}

export function decideGuestEngagement(
  s: GuestEngagementState, spend: GuestSpendSnapshot | null | undefined,
): GuestEngagementDecision {
  const d = GUEST_ENGAGEMENT_PILOT;
  const i = s.incident;
  const valid = severities.includes(i.severity) && progresses.includes(i.progress) &&
    [s.regularUsedSeconds,s.serviceReserveUsedSeconds,s.emergencyUsedSeconds,s.requestedActiveSeconds,i.consecutiveNoProgress].every(counter) &&
    s.requestedActiveSeconds > 0 &&
    s.regularUsedSeconds <= d.regularSeconds &&
    s.serviceReserveUsedSeconds <= d.unresolvedReserveSeconds &&
    s.emergencyUsedSeconds <= d.emergencyReserveSeconds &&
    [s.verifiedScope,s.stopRequested,i.closureConfirmed,i.handoffAccepted].every(x => typeof x === 'boolean');
  const unresolved = i.closureConfirmed !== true && i.severity !== 'none';
  const emergency = unresolved && i.severity !== 'service';
  const safety = emergency && i.severity !== 'urgent_access_or_damage';
  const requestHandoff = unresolved && (emergency || i.consecutiveNoProgress >= d.noProgressTurns) && i.handoffAccepted !== true;
  const fallback: GuestEngagementDecision['fallback'] = safety ? 'immediate_safety_guidance' :
    emergency ? 'urgent_operator_contact' : unresolved ? 'service_text' : 'none';
  const out = (action: GuestEngagementDecision['action'], reason: string,
    pool: GuestEngagementDecision['pool'] = null, remainingSeconds = 0,
    handoff = requestHandoff): GuestEngagementDecision =>
    ({action,reason,pool,remainingSeconds,mayRequestReservation:action==='continue_voice',requestHandoff:handoff,fallback});
  if (!valid) return {...out('text_only','invalid_server_state',null,0,true),fallback:'immediate_safety_guidance'};
  if (s.stopRequested) return out('conclude','user_requested_stop');
  if (i.closureConfirmed && i.severity !== 'none') return out('conclude','incident_closed');
  if (!s.verifiedScope) return out('text_only','scope_unverified');
  const productive = i.progress === 'actionable' || i.progress === 'needed_clarification';
  // Emergency escalation is independent of budget/time and happens on the first report.
  // Never postpone calling local emergency services to keep a dialogue going.
  if (emergency) {
    if (!productive || i.consecutiveNoProgress >= d.noProgressTurns)
      return out('text_only','emergency_no_progress',null,0,requestHandoff);
    const remaining = d.emergencyReserveSeconds - s.emergencyUsedSeconds;
    if (s.requestedActiveSeconds > remaining) return out('text_only','emergency_time_exhausted',null,remaining,!i.handoffAccepted);
    if (!canRequestSpend(spend,true)) return out('text_only','financial_gate_denied',null,remaining,requestHandoff);
    return out('continue_voice','emergency_reserve', 'emergency_reserve', remaining);
  }
  if (unresolved && (!productive || i.consecutiveNoProgress >= d.noProgressTurns))
    return out('text_only','service_no_progress',null,0,requestHandoff);
  const regular = d.regularSeconds - s.regularUsedSeconds;
  if (s.requestedActiveSeconds <= regular) {
    if (!canRequestSpend(spend,false)) return out('text_only','financial_gate_denied',null,regular);
    return out('continue_voice','regular','regular',regular);
  }
  const reserve = d.unresolvedReserveSeconds - s.serviceReserveUsedSeconds;
  if (!unresolved || !productive) return out('conclude','ordinary_time_exhausted');
  if (s.requestedActiveSeconds > reserve) return out('text_only','service_reserve_exhausted',null,reserve,!i.handoffAccepted);
  if (!canRequestSpend(spend,false)) return out('text_only','financial_gate_denied',null,reserve,!i.handoffAccepted);
  return out('continue_voice','service_reserve','service_reserve',reserve);
}

/** Narrow, deterministic recognition of direct emergency reports in RU/EN.
 * This is a conservative safety entry point, not comprehensive semantic triage.
 * Do not turn a quoted/hypothetical incident into authorization or a paid call.
 */
export function detectDirectVoiceEmergency(text: string): 'urgent_access_or_damage' | 'immediate_safety' | null {
  const n = text.toLowerCase().replace(/ё/g,'е').replace(/[’‘]/g,"'").trim();
  if (!n || /^(?:what if|how to|if there is|если|что делать если|как действовать при|расскажите о)\b/iu.test(n) ||
      /^(?:если|что делать,? если|как действовать при|расскажите о)/u.test(n)) return null;
  if (/\b(?:there is (?:a )?(?:fire|smoke|gas leak)|i (?:can )?smell gas|we (?:can )?smell gas|(?:i|we) (?:am|are) in immediate danger|(?:i|we) (?:am|are) trapped|someone is unconscious)\b/i.test(n) ||
      /(?:пахнет газом|запах газа|вижу дым|квартира горит|у нас пожар|пожар в квартире|не могу выйти из горящей|человек без сознания|мне угрожают)/u.test(n))
    return 'immediate_safety';
  if (/\b(?:locked out|(?:cannot|can't|cant) (?:get in|enter)|lock (?:failed|is broken)|(?:door|entry) code (?:doesn't work|does not work)|water is flooding)\b/i.test(n) ||
      /(?:не могу (?:войти|попасть в квартиру)|не можем (?:войти|попасть в квартиру)|замок (?:сломался|не работает)|код двери не работает|нас затапливает|вода течет с потолка)/u.test(n))
    return 'urgent_access_or_damage';
  return null;
}

/** Free response when no trusted incident ledger/reservation is available.
 * No promise of dispatch, no secret disclosure, no paid generation authorization.
 */
export function emergencyTextFallback(severity: 'urgent_access_or_damage' | 'immediate_safety', ru: boolean): string {
  if (severity === 'immediate_safety') return ru
    ? 'Если вам угрожает опасность, перейдите в безопасное место, если это возможно, и немедленно обратитесь в местные экстренные службы. Не ждите ответа ASI. Вызов помощи не подтверждён.'
    : 'If you are in danger, move to safety if you can and contact local emergency services immediately. Do not wait for ASI. Emergency dispatch has not been confirmed.';
  return ru
    ? 'Понимаю, ситуация срочная. Свяжитесь с ответственным по объекту через контакты в бронировании. Если есть угроза безопасности, обратитесь в экстренные службы. Не пытайтесь взламывать замок. Передача обращения не подтверждена.'
    : 'I understand this is urgent. Contact the property manager using your booking contacts. If you are in danger, contact local emergency services. Do not force the lock. Handoff delivery has not been confirmed.';
}
