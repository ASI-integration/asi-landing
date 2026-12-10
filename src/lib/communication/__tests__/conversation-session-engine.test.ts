import { describe, it, expect, beforeEach } from 'vitest';
import {
  __resetConversationSessionEngineForTests,
  appendSessionMessage,
  buildSessionContextForLLM,
  getOrCreateConversationSession,
  transitionConversationSessionState,
  updateSessionFactsAndSummary,
} from '../conversation-session-engine';
import type { InboundMessageEnvelope } from '../types';

function makeEnvelope(overrides?: Partial<InboundMessageEnvelope>): InboundMessageEnvelope {
  return {
    channel: 'telegram',
    externalUserId: 'u_1',
    chatId: '42',
    messageText: 'hello',
    receivedAt: new Date(),
    update_id: 1,
    ...overrides,
  };
}

describe('conversation-session-engine', () => {
  beforeEach(() => __resetConversationSessionEngineForTests());

  it('creates a session on first inbound and reuses it on next inbound', () => {
    const env = makeEnvelope();
    const first = getOrCreateConversationSession({ envelope: env, identity: undefined });
    expect(first.created).toBe(true);
    const second = getOrCreateConversationSession({ envelope: env, identity: undefined });
    expect(second.created).toBe(false);
    expect(second.session.sessionId).toBe(first.session.sessionId);
  });

  it('accumulates memory (lastMessages) and persists extracted facts + summary', () => {
    const env = makeEnvelope({ messageText: 'We arrive 2026-05-01, 2 guests, parking please' });
    const { session: s0, key } = getOrCreateConversationSession({ envelope: env, identity: undefined });
    const s1 = appendSessionMessage({ key, session: s0, direction: 'inbound', content: env.messageText! });
    const s2 = updateSessionFactsAndSummary({ key, session: s1, text: env.messageText! });
    expect(s2.memory.lastMessages.length).toBe(1);
    expect(s2.memory.extractedFacts.guest_count).toBe(2);
    expect(s2.memory.extractedFacts.requested_dates).toContain('2026-05-01');
    expect(s2.memory.extractedFacts.parking).toBe(true);
    expect(typeof s2.memory.summary).toBe('string');
    expect(s2.memory.summary!.length).toBeGreaterThan(0);
  });

  it('injects session context into LLM block', () => {
    const env = makeEnvelope({ messageText: 'need invoice for payment' });
    const { session: s0, key } = getOrCreateConversationSession({ envelope: env, identity: undefined });
    const s1 = appendSessionMessage({ key, session: s0, direction: 'inbound', content: env.messageText! });
    const s2 = updateSessionFactsAndSummary({ key, session: s1, text: env.messageText! });
    const block = buildSessionContextForLLM(s2);
    expect(block).toContain('--- Session Context ---');
    expect(block).toContain('state:');
    expect(block).toContain('lastMessages:');
    expect(block).toContain('payment');
  });

  it('allows valid state transitions and blocks invalid ones', () => {
    const env = makeEnvelope();
    const { session: s0 } = getOrCreateConversationSession({ envelope: env, identity: undefined });
    const s1 = transitionConversationSessionState(s0, 'awaiting_input', 'need_details');
    expect(s1.state).toBe('awaiting_input');
    const s2 = transitionConversationSessionState(s1, 'resolved', 'done');
    expect(s2.state).toBe('resolved');
    const s3 = transitionConversationSessionState(s2, 'escalated', 'should_not_jump');
    // resolved -> escalated is not allowed by our minimal machine; should stay resolved
    expect(s3.state).toBe('resolved');
  });
});


describe('account and stay scoped guest session history',()=>{
  const identity={role:'guest' as const,entityType:'reservation' as const,status:'resolved' as const,confidence:1,
    accountId:'owner-A',guestId:'guest-1',propertyId:'property-1',reservationId:'booking-1'};
  beforeEach(()=>__resetConversationSessionEngineForTests());
  it('does not import legacy history or cross accounts for identical chat and guest IDs',()=>{
    const env=makeEnvelope();
    const old=getOrCreateConversationSession({envelope:env,identity:{...identity,accountId:undefined}});
    appendSessionMessage({key:old.key,session:old.session,direction:'inbound',content:'legacy-private'});
    const a=getOrCreateConversationSession({envelope:env,identity});
    expect(a.session.memory.lastMessages).toEqual([]);
    appendSessionMessage({key:a.key,session:a.session,direction:'inbound',content:'owner-A-private'});
    const b=getOrCreateConversationSession({envelope:env,identity:{...identity,accountId:'owner-B'}});
    expect(b.key).not.toBe(a.key);expect(b.session.memory.lastMessages).toEqual([]);
    expect(getOrCreateConversationSession({envelope:env,identity}).session.memory.lastMessages[0].content).toBe('owner-A-private');
    expect(a.session.propertyId).toBe(identity.propertyId);expect(a.session.reservationId).toBe(identity.reservationId);
  });
  it('isolates another stay, property and guest-only binding from current booking',()=>{
    const env=makeEnvelope();
    const a=getOrCreateConversationSession({envelope:env,identity});
    appendSessionMessage({key:a.key,session:a.session,direction:'inbound',content:'booking-private'});
    for(const i of [{...identity,reservationId:'booking-2'},{...identity,propertyId:'property-2'},
      {...identity,propertyId:undefined,reservationId:undefined}]){
      const b=getOrCreateConversationSession({envelope:env,identity:i});
      expect(b.key).not.toBe(a.key);expect(b.session.memory.lastMessages).toEqual([]);
    }
  });
  it('rejects attempts to persist a scoped session under another tenant or legacy key',()=>{
    const env=makeEnvelope(),a=getOrCreateConversationSession({envelope:env,identity});
    const b=getOrCreateConversationSession({envelope:env,identity:{...identity,accountId:'owner-B'}});
    for(const key of [b.key,'telegram:guest-1']){
      expect(()=>appendSessionMessage({key,session:a.session,direction:'inbound',content:'private'})).toThrow('conversation_session_scope_mismatch');
    }
    expect(getOrCreateConversationSession({envelope:env,identity:{...identity,accountId:'owner-B'}}).session.memory.lastMessages).toEqual([]);
  });
  it('does not trust inbound metadata for selecting a scoped memory key',()=>{
    const env=makeEnvelope(),a=getOrCreateConversationSession({envelope:env,identity});
    const b=getOrCreateConversationSession({envelope:{...env,metadata:{accountId:'owner-A',guestId:'guest-1',scopedMemoryKey:a.key}}});
    expect(b.key).not.toBe(a.key);expect(b.session.scopedMemoryKey).toBeUndefined();
  });
});
