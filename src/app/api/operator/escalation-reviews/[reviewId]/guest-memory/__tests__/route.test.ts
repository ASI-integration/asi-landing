import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import {
  __resetEscalationReviewStoreForTests,
  __setEscalationReviewStoreHealthForTests,
  createOrUpdateEscalationReview,
} from '@/lib/communication/operator-review';

const recordEvent = vi.hoisted(() => vi.fn(async (_event: unknown) => undefined));
let rowsByTable: Record<string, Record<string, unknown>[]> | undefined;

vi.mock('@/lib/communication/channels', () => ({
  getChannelAdapter: () => ({ sendMessage: async () => true }),
}));

const mocks = vi.hoisted(() => ({
  accountId: 'account-a' as string | null,
  canonicalOwner: 'account-a' as string | null,
  loadMemory: vi.fn(async (_arg: unknown) => ({ profile: null, preferences: [], events: [] })),
  upsertPreference: vi.fn(async (_arg: unknown) => undefined),
  deleteItem: vi.fn(async (_arg: unknown) => undefined),
  correctEvent: vi.fn(async (_arg: unknown) => undefined),
  forgetAll: vi.fn(async (_arg: unknown) => undefined),
  recordCorporate: vi.fn(async (_arg: unknown) => undefined),
  recordSeen: vi.fn(async (_arg: unknown) => undefined),
  bindChannel: vi.fn(async (_arg: unknown) => undefined),
}));

vi.mock('@/lib/auth', () => ({
  getSession: vi.fn(async () => ({ userId: 'operator-1', email: 'operator@example.com' })),
}));

vi.mock('@/lib/accounts', () => ({
  resolveAccountIdForUser: vi.fn(async () => mocks.accountId),
}));

vi.mock('@/lib/communication/guest-long-term-memory', async original => {
  const actual = await original<typeof import('@/lib/communication/guest-long-term-memory')>();
  return {
    ...actual,
    recordGuestOperationalEvent: recordEvent,
    resolveReviewGuestMemoryScope: async (review: Parameters<typeof actual.resolveReviewGuestMemoryScope>[0]) => {
      if (!rowsByTable) return mocks.canonicalOwner
        ? { accountId: mocks.canonicalOwner, guestId: review.source?.guest_id } : null;
      return actual.resolveReviewGuestMemoryScope(review, {
        from(table) {
          let matches = [...(rowsByTable?.[table] ?? [])];
          const query = {
            select: () => query,
            eq(field: string, value: unknown) {
              matches = matches.filter(row => row[field] === value);
              return query;
            },
            maybeSingle: async () => ({ data: matches.length === 1 ? matches[0] : null, error: null }),
          };
          return query;
        },
      });
    },
  loadGuestLongTermMemory: (arg: unknown) => mocks.loadMemory(arg),
  upsertGuestPreference: (arg: unknown) => mocks.upsertPreference(arg),
  deleteGuestMemoryItem: (arg: unknown) => mocks.deleteItem(arg),
  correctGuestOperationalEvent: (arg: unknown) => mocks.correctEvent(arg),
  forgetGuestLongTermMemory: (arg: unknown) => mocks.forgetAll(arg),
  recordVerifiedCorporateGuestProfile: (arg: unknown) => mocks.recordCorporate(arg),
    recordGuestSeen: (arg: unknown) => mocks.recordSeen(arg),
  };
});

vi.mock('@/lib/communication/identity-binding', () => ({
  recordVerifiedGuestChannelBinding: (arg: unknown) => mocks.bindChannel(arg),
}));

describe('operator guest-memory tenant boundary', () => {
  beforeEach(() => {
    rowsByTable = undefined;
    recordEvent.mockClear();
    __resetEscalationReviewStoreForTests();
    mocks.accountId = 'account-a';
    mocks.canonicalOwner = 'account-a';
    mocks.loadMemory.mockClear();
    mocks.upsertPreference.mockClear();
    mocks.deleteItem.mockClear();
    mocks.correctEvent.mockClear();
    mocks.forgetAll.mockClear();
    mocks.recordCorporate.mockClear();
    mocks.recordSeen.mockClear();
    mocks.bindChannel.mockClear();
  });

  it.each([undefined, 'telegram', 'guest_lifecycle_v1'])(
    'checks persisted provenance for GET, PATCH and handoff (%s)', async marker => {
      const current = marker === 'guest_lifecycle_v1';
      rowsByTable = {
        properties: [{ id: 'p-a', account_id: 'account-a' }],
        tg_guest_reservations: [{ id: 'source-reservation', property_id: 'p-a', guest_id: 'guest-1' }],
        booking_ops_records: [{ id: 'booking-record', booking_id: 'source-reservation', account_id: 'account-a', property_id: 'p-a' }],
      };
      const { GET, PATCH } = await import('../route');
      const { requestOperatorHandoff, resolveOperatorHandoffWithReply } = await import('@/lib/communication/handoff-lock');
      const review = requestOperatorHandoff({
        accountId: 'account-a', propertyId: 'p-a', reservationId: current ? 'booking-record' : 'source-reservation',
        sessionId: 'provenance-' + marker, channel: 'telegram', targetId: '1001',
        escalationReason: 'maintenance',
        source: { guest_id: 'guest-1', ...(current ? { source: marker } : marker ? { reservation_source: marker } : {}) },
      });
      const ctx = { params: Promise.resolve({ reviewId: review.reviewId }) };
      const edit = () => PATCH(new NextRequest('http://localhost', {
        method: 'PATCH', body: JSON.stringify({ action: 'correct_preference', key: 'language', value: 'ru' }),
      }), ctx);
      expect((await GET(new NextRequest('http://localhost'), ctx)).status).toBe(200);
      expect((await edit()).status).toBe(200);
      rowsByTable.tg_guest_reservations[0].guest_id = 'wrong-guest';
      expect((await GET(new NextRequest('http://localhost'), ctx)).status).toBe(403);
      expect((await edit()).status).toBe(403);
      rowsByTable.tg_guest_reservations[0].guest_id = 'guest-1';
      rowsByTable.properties[0].account_id = 'new-owner';
      expect((await GET(new NextRequest('http://localhost'), ctx)).status).toBe(403);
      expect((await edit()).status).toBe(403);
      expect((await PATCH(new NextRequest('http://localhost', {
        method: 'PATCH', body: JSON.stringify({ action: 'forget_all' }),
      }), ctx)).status).toBe(403);
      rowsByTable.properties[0].account_id = 'account-a';
      rowsByTable.booking_ops_records[0].account_id = 'foreign-account';
      expect((await GET(new NextRequest('http://localhost'), ctx)).status).toBe(403);
      rowsByTable.booking_ops_records[0].account_id = 'account-a';
      const result = await resolveOperatorHandoffWithReply({ reviewId: review.reviewId, operatorId: 'operator-1', replyText: 'Готово' });
      expect(result.ok).toBe(true);
      expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'account-a', guestId: 'guest-1' }));
      rowsByTable.booking_ops_records[0].property_id = 'foreign-property';
      const denied = requestOperatorHandoff({
        accountId: 'account-a', propertyId: 'p-a', reservationId: current ? 'booking-record' : 'source-reservation',
        sessionId: 'foreign-provenance-' + marker, channel: 'telegram', targetId: '1002',
        escalationReason: 'maintenance', source: { guest_id: 'guest-1', ...(current ? { source: marker } : {}) },
      });
      await resolveOperatorHandoffWithReply({ reviewId: denied.reviewId, operatorId: 'operator-1', replyText: 'Ответ' });
      expect(recordEvent).toHaveBeenCalledOnce();
    },
  );

  it('reads memory only through the authenticated account scope', async () => {
    const review = createOrUpdateEscalationReview({
      accountId: 'account-a', propertyId:'p-a',
      sessionId: 'memory-same-account',
      channel: 'telegram',
      targetId: '1',
      escalationReason: 'REQUIRES_OPERATOR',
      source: { guest_id: 'guest-1' },
    });
    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost'), { params: Promise.resolve({ reviewId: review.reviewId }) });

    expect(res.status).toBe(200);
    expect(mocks.loadMemory).toHaveBeenCalledOnce();
    expect(mocks.loadMemory).toHaveBeenCalledWith({ accountId: 'account-a', guestId: 'guest-1' });
  });

  it('denies read and write when canonical ownership conflicts',async()=>{const review=createOrUpdateEscalationReview({accountId:'account-a',propertyId:'p-b',sessionId:'mismatch',channel:'telegram',targetId:'8',escalationReason:'REQUIRES_OPERATOR',source:{guest_id:'guest-1'}});mocks.canonicalOwner='account-b';const {GET,PATCH}=await import('../route');const ctx={params:Promise.resolve({reviewId:review.reviewId})};expect((await GET(new NextRequest('http://localhost'),ctx)).status).toBe(403);expect((await PATCH(new NextRequest('http://localhost',{method:'PATCH',body:JSON.stringify({action:'forget_all'})}),ctx)).status).toBe(403);expect(mocks.loadMemory).not.toHaveBeenCalled();expect(mocks.forgetAll).not.toHaveBeenCalled();});

  it('hides a foreign review before any guest-memory read', async () => {
    const review = createOrUpdateEscalationReview({
      accountId: 'account-b',
      sessionId: 'memory-cross-account',
      channel: 'telegram',
      targetId: '2',
      escalationReason: 'REQUIRES_OPERATOR',
      source: { guest_id: 'guest-shared' },
    });
    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost'), { params: Promise.resolve({ reviewId: review.reviewId }) });

    expect(res.status).toBe(404);
    expect(mocks.loadMemory).not.toHaveBeenCalled();
  });

  it('blocks cross-account memory mutation before write adapters', async () => {
    const review = createOrUpdateEscalationReview({
      accountId: 'account-b',
      sessionId: 'memory-cross-account-patch',
      channel: 'telegram',
      targetId: '3',
      escalationReason: 'REQUIRES_OPERATOR',
      source: { guest_id: 'guest-shared' },
    });
    const { PATCH } = await import('../route');
    const req = new NextRequest('http://localhost', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'correct_preference', key: 'parking', value: 'needed' }),
    });
    const res = await PATCH(req, { params: Promise.resolve({ reviewId: review.reviewId }) });

    expect(res.status).toBe(404);
    expect(mocks.upsertPreference).not.toHaveBeenCalled();
    expect(mocks.loadMemory).not.toHaveBeenCalled();
  });

  it('confirms corporate affiliation and channel link only in the authenticated review scope', async () => {
    const review = createOrUpdateEscalationReview({
      accountId: 'account-a', propertyId:'p-a', sessionId: 'corporate-review', channel: 'telegram', targetId: '5',
      escalationReason: 'REQUIRES_OPERATOR', source: { guest_id: 'guest-1' },
    });
    const { PATCH } = await import('../route');
    const call = (body: Record<string, unknown>) => PATCH(new NextRequest('http://localhost', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ reviewId: review.reviewId }) });
    expect((await call({ action: 'confirm_corporate_profile', companyId: 'c1', companyName: 'Company' })).status).toBe(400);
    expect(mocks.recordCorporate).not.toHaveBeenCalled();
    expect((await call({ action: 'confirm_corporate_profile', confirmed: true, companyId: 'c1', companyName: 'Company', accountId: 'account-b', guestId: 'guest-b' })).status).toBe(200);
    expect(mocks.recordCorporate).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'account-a', guestId: 'guest-1', source: 'operator_confirmed' }));
    expect((await call({ action: 'confirm_verified_channel', confirmed: true, channel: 'email', externalRef: 'guest@example.test', accountId: 'account-b', guestId: 'guest-b' })).status).toBe(200);
    expect(mocks.bindChannel).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'account-a', guestId: 'guest-1', source: 'operator_confirmed' }));
    mocks.accountId = 'account-b';
    expect((await call({ action: 'confirm_verified_channel', confirmed: true, channel: 'email', externalRef: 'guest@example.test' })).status).toBe(404);
    expect(mocks.bindChannel).toHaveBeenCalledTimes(1);
  });

  it('returns 503 and touches no memory when the review store is unhealthy', async () => {
    const review = createOrUpdateEscalationReview({
      accountId: 'account-a', propertyId:'p-a',
      sessionId: 'memory-unhealthy',
      channel: 'telegram',
      targetId: '4',
      escalationReason: 'REQUIRES_OPERATOR',
      source: { guest_id: 'guest-1' },
    });
    __setEscalationReviewStoreHealthForTests(false);
    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost'), { params: Promise.resolve({ reviewId: review.reviewId }) });

    expect(res.status).toBe(503);
    expect(mocks.loadMemory).not.toHaveBeenCalled();
  });
});
