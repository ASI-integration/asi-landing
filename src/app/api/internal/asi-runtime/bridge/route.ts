import { NextResponse } from 'next/server';
import { handleRuntimeBridgeChatRequest } from './handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  return handleRuntimeBridgeChatRequest(request);
}
