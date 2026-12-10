import { NextResponse } from 'next/server';
import { handlePartnerCommunicationEvent } from './handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  return handlePartnerCommunicationEvent(req);
}
