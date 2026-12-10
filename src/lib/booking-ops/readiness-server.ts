import { supabase } from '@/lib/supabase';
import type {BookingOpsTelegramDraft,BookingOpsTelegramDraftStatus} from './types';

export async function fetchTelegramDraftStatusesForRecord(
  recordId: string,
): Promise<Pick<BookingOpsTelegramDraft, 'status'>[]> {
  const id = String(recordId ?? '').trim();
  if (!id) return [];

  const { data, error } = await supabase
    .from('booking_ops_telegram_drafts')
    .select('status')
    .eq('booking_ops_record_id', id);

  if (error || !data) return [];
  return (data as Array<{ status: string }>).map((row) => ({
    status: row.status as BookingOpsTelegramDraftStatus,
  }));
}
