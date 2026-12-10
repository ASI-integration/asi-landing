/**
 * MAX Bot API webhook.
 *
 * MAX is production webhook-only here: valid message_created events are
 * normalized into the shared communication envelope and processed by the
 * canonical communication orchestrator.
 */

import { NextResponse } from 'next/server';
import { verifiedMaxGuestScope } from '@/lib/communication/webhook-guest-scope';
import { processMessage } from '@/lib/communication/orchestrator';
import { processMaxVoiceUpdate } from '@/lib/communication/max-voice-inbound';
import {
  MaxAdapter,
  type MaxWebhookPayload,
  maxWebhookAudioAttachment,
  maxWebhookEventType,
  maxWebhookHasProcessableMessage,
  verifyMaxWebhookSecret,
} from '@/lib/communication/channels/max';

export const runtime = 'nodejs';

const adapter = new MaxAdapter();

export async function POST(req: Request): Promise<Response> {
  if (!verifyMaxWebhookSecret(req.headers.get('x-max-bot-api-secret'))) {
    console.warn('[max:webhook] secret mismatch');
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let payload: MaxWebhookPayload;
  try {
    payload = (await req.json()) as MaxWebhookPayload;
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  if (!payload || typeof payload !== 'object') return NextResponse.json({error:'invalid_payload'},{status:400});
  const eventType = maxWebhookEventType(payload);
  if (eventType !== 'message_created') {
    return NextResponse.json({ ok: true, ignored: true, reason: 'unsupported_event' }, { status: 200 });
  }

  if (!maxWebhookHasProcessableMessage(payload)) {
    return NextResponse.json({ ok: true, ignored: true, reason: 'empty_message' }, { status: 200 });
  }

  try {
    const scope = verifiedMaxGuestScope(payload);
    if (!scope) return NextResponse.json({ok:true,ignored:true,reason:'unverified_scope'}, {status:200});
    if (maxWebhookAudioAttachment(payload)) {
      const result = await processMaxVoiceUpdate(payload, scope);
      if (process.env.COMM_PIPELINE_DEBUG === '1') {
        console.log('[max:webhook] voice_processed', { outcome: result.outcome });
      }
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    const envelope = await adapter.normalizeInbound(payload);
    if (envelope.externalUserId !== scope.authenticatedExternalRef) return NextResponse.json({ok:true,ignored:true,reason:'sender_mismatch'});
    const result = await processMessage(envelope, scope);
    if (process.env.COMM_PIPELINE_DEBUG === '1') {
      console.log('[max:webhook] processed', {
        outcome: result.outcome,
        chat_id: envelope.chatId,
      });
    }
  } catch (error) {
    console.error('[max:webhook] processMessage threw', {
      error_type: (error as Error).name || 'unexpected',
    });
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
