import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { resolveAccountIdForUser } from '@/lib/accounts';
import { getEscalationReviewForAccount } from '@/lib/communication/operator-review';
import {
  correctGuestOperationalEvent,
  deleteGuestMemoryItem,
  forgetGuestLongTermMemory,
  loadGuestLongTermMemory,
  recordGuestSeen,
  resolveGuestMemoryAccountId,
  recordVerifiedCorporateGuestProfile,
  upsertGuestPreference,
  type GuestPreferenceKey,
} from '@/lib/communication/guest-long-term-memory';

import { recordVerifiedGuestChannelBinding, type VerifiedChannel } from '@/lib/communication/identity-binding';

export const dynamic = 'force-dynamic';

async function authorizedReview(reviewId: string) {
  const session = await getSession();
  if (!session.userId) return { ok: false as const, error: 'unauthorized' as const };
  const accountId = await resolveAccountIdForUser(session.userId);
  if (!accountId || accountId === 'legacy') {
    return { ok: false as const, error: 'account_workspace_unavailable' as const };
  }
  let review;
  try {
    review = getEscalationReviewForAccount(reviewId, accountId);
  } catch (error) {
    if (error instanceof Error && error.message === 'operator_review_store_unhealthy') {
      return { ok: false as const, error: 'operator_review_store_unhealthy' as const };
    }
    throw error;
  }
  if (!review) return { ok: false as const, error: 'not_found' as const };
  const guestId = String(review.source?.guest_id ?? '').trim();
  if (!guestId) return { ok: false as const, error: 'guest_memory_unavailable' as const };
  const owner=await resolveGuestMemoryAccountId({accountId,guestId,propertyId:review.propertyId,reservationId:review.reservationId,...(review.channel==='telegram'&&review.source?.source!=='guest_lifecycle_v1'?{reservationSource:'telegram' as const}:{})});
  if(owner!==accountId)return {ok:false as const,error:'guest_memory_scope_unverified' as const};
  return { ok: true as const, session, review, accountId, guestId };
}

function errorResponse(error: string) {
  if (error === 'unauthorized') return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (error === 'account_workspace_unavailable') return NextResponse.json({ error }, { status: 403 });
  if (error === 'operator_review_store_unhealthy') return NextResponse.json({ error }, { status: 503 });
  if (error === 'guest_memory_scope_unverified') return NextResponse.json({error}, {status:403});
  if (error === 'not_found') return NextResponse.json({ error }, { status: 404 });
  return NextResponse.json({ ok: true, memory: null, unavailable: true });
}

export async function GET(_req: NextRequest, ctx: { params: { reviewId: string } }) {
  const authorized = await authorizedReview(ctx.params.reviewId);
  if (!authorized.ok) return errorResponse(authorized.error);
  try {
    const memory = await loadGuestLongTermMemory({ accountId: authorized.accountId, guestId: authorized.guestId });
    return NextResponse.json({ ok: true, memory });
  } catch (error) {
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : 'guest_memory_load_failed',
    }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, ctx: { params: { reviewId: string } }) {
  const authorized = await authorizedReview(ctx.params.reviewId);
  if (!authorized.ok) return errorResponse(authorized.error);

  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  const action = String(body.action ?? '');
  try {
    if (action === 'correct_preference') {
      await upsertGuestPreference({
        accountId: authorized.accountId,
        guestId: authorized.guestId,
        key: String(body.key ?? '') as GuestPreferenceKey,
        value: String(body.value ?? ''),
        source: 'operator_confirmed',
        sourceRef: `operator:${authorized.session.userId}:review:${authorized.review.reviewId}`,
        confidence: 1,
      });
    } else if (action === 'delete_preference' || action === 'delete_event') {
      await deleteGuestMemoryItem({
        accountId: authorized.accountId,
        guestId: authorized.guestId,
        kind: action === 'delete_preference' ? 'preference' : 'event',
        itemId: String(body.itemId ?? ''),
      });
    } else if (action === 'correct_event') {
      await correctGuestOperationalEvent({
        accountId: authorized.accountId,
        guestId: authorized.guestId,
        itemId: String(body.itemId ?? ''),
        summary: String(body.summary ?? ''),
        sourceRef: `operator:${authorized.session.userId}:review:${authorized.review.reviewId}`,
      });
    } else if (action === 'confirm_corporate_profile') {
      if (body.confirmed !== true || typeof body.companyId !== 'string' || typeof body.companyName !== 'string') {
        return NextResponse.json({ ok: false, error: 'operator_confirmation_required' }, { status: 400 });
      }
      await recordVerifiedCorporateGuestProfile({
        accountId: authorized.accountId, guestId: authorized.guestId,
        companyId: body.companyId, companyName: body.companyName,
        source: 'operator_confirmed',
        sourceRef: `operator:${authorized.session.userId}:review:${authorized.review.reviewId}`,
      });
    } else if (action === 'confirm_verified_channel') {
      if (body.confirmed !== true || typeof body.channel !== 'string' || typeof body.externalRef !== 'string'
          || !['telegram','vk','email','phone','whatsapp','max'].includes(body.channel)) {
        return NextResponse.json({ ok: false, error: 'operator_confirmation_required' }, { status: 400 });
      }
      await recordGuestSeen({ accountId: authorized.accountId, guestId: authorized.guestId });
      await recordVerifiedGuestChannelBinding({
        accountId: authorized.accountId, guestId: authorized.guestId,
        channel: body.channel as VerifiedChannel, externalRef: body.externalRef,
        source: 'operator_confirmed',
        sourceRef: `operator:${authorized.session.userId}:review:${authorized.review.reviewId}`,
      });
    } else if (action === 'forget_all') {
      await forgetGuestLongTermMemory({ accountId: authorized.accountId, guestId: authorized.guestId });
    } else {
      return NextResponse.json({ ok: false, error: 'unknown_action' }, { status: 400 });
    }

    const memory = action === 'forget_all'
      ? { profile: null, preferences: [], events: [] }
      : await loadGuestLongTermMemory({ accountId: authorized.accountId, guestId: authorized.guestId });
    return NextResponse.json({ ok: true, memory });
  } catch (error) {
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : 'guest_memory_update_failed',
    }, { status: 400 });
  }
}
