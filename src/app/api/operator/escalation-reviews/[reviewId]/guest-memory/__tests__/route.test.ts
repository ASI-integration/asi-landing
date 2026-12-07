import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import {
  __resetEscalationReviewStoreForTests,
  __setEscalationReviewStoreHealthForTests,
  createOrUpdateEscalationReview,
} from '@/lib/communication/operator-review';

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

vi.mock('@/lib/communication/guest-long-term-memory', () => ({
  resolveGuestMemoryAccountId: async () => mocks.canonicalOwner,
  loadGuestLongTermMemory: (arg: unknown) => mocks.loadMemory(arg),
  upsertGuestPreference: (arg: unknown) => mocks.upsertPreference(arg),
  deleteGuestMemoryItem: (arg: unknown) => mocks.deleteItem(arg),
  correctGuestOperationalEvent: (arg: unknown) => mocks.correctEvent(arg),
  forgetGuestLongTermMemory: (arg: unknown) => mocks.forgetAll(arg),
  recordVerifiedCorporateGuestProfile: (arg: unknown) => mocks.recordCorporate(arg),
  recordGuestSeen: (arg: unknown) => mocks.recordSeen(arg),
}));

vi.mock('@/lib/communication/identity-binding', () => ({
  recordVerifiedGuestChannelBinding: (arg: unknown) => mocks.bindChannel(arg),
}));

describe('operator guest-memory tenant boundary', () => {
  beforeEach(() => {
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
    const res = await GET(new NextRequest('http://localhost'), { params: { reviewId: review.reviewId } });

    expect(res.status).toBe(200);
    expect(mocks.loadMemory).toHaveBeenCalledOnce();
    expect(mocks.loadMemory).toHaveBeenCalledWith({ accountId: 'account-a', guestId: 'guest-1' });
  });

  it('denies read and write when canonical ownership conflicts',async()=>{const review=createOrUpdateEscalationReview({accountId:'account-a',propertyId:'p-b',sessionId:'mismatch',channel:'telegram',targetId:'8',escalationReason:'REQUIRES_OPERATOR',source:{guest_id:'guest-1'}});mocks.canonicalOwner='account-b';const {GET,PATCH}=await import('../route');const ctx={params:{reviewId:review.reviewId}};expect((await GET(new NextRequest('http://localhost'),ctx)).status).toBe(403);expect((await PATCH(new NextRequest('http://localhost',{method:'PATCH',body:JSON.stringify({action:'forget_all'})}),ctx)).status).toBe(403);expect(mocks.loadMemory).not.toHaveBeenCalled();expect(mocks.forgetAll).not.toHaveBeenCalled();});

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
    const res = await GET(new NextRequest('http://localhost'), { params: { reviewId: review.reviewId } });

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
    const res = await PATCH(req, { params: { reviewId: review.reviewId } });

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
    }), { params: { reviewId: review.reviewId } });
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
    const res = await GET(new NextRequest('http://localhost'), { params: { reviewId: review.reviewId } });

    expect(res.status).toBe(503);
    expect(mocks.loadMemory).not.toHaveBeenCalled();
  });
});
