import { handleRuntimeBridgeChatRequest } from '../handler';
import { RUNTIME_BRIDGE_CHAT_OPERATIONS } from '@/lib/asi-runtime/bridge-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ operation: string }> },
) {
  const { operation } = await context.params;
  if (!RUNTIME_BRIDGE_CHAT_OPERATIONS.includes(
    operation as typeof RUNTIME_BRIDGE_CHAT_OPERATIONS[number],
  )) {
    return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  }
  return handleRuntimeBridgeChatRequest(request, operation);
}
