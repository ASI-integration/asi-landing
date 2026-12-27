// Mirror the posting pairs of settle_closed_booking_finance. No zero-value rows are written.
type Row = Record<string, unknown>;

function cents(v: unknown) {
  if (!((typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) ||
    (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0))) throw Error('invalid_cents');
  return BigInt(v);
}

export function reconcileOwnerJournal(report: Row, entries: Row[]) {
  try {
    const zero = BigInt(0);
    if (typeof report.currency !== 'string' || !/^[A-Z]{3}$/.test(report.currency)) return null;
    const gross = cents(report.gross_revenue_cents);
    const held = cents(report.deposit_hold_cents);
    const retained = cents(report.deposit_retained_cents);
    const expense = cents(report.operational_expenses_cents);
    const fee = cents(report.management_commission_cents);
    const ota = cents(report.ota_commission_cents);
    const refund = cents(report.booking_refund_cents);
    if (refund + ota > gross || (report.cancellation_penalty_cents != null &&
        cents(report.cancellation_penalty_cents) !== gross-refund)) return null;
    const payout = cents(report.owner_payout_cents);
    if (cents(report.balance_difference_cents) !== zero || retained > held ||
        payout !== gross - refund - ota - expense - fee + retained) return null;
    const expected = new Map<string, [bigint, bigint]>();
    function pair(type: string, dr: string, cr: string, amount: bigint) {
      if (amount === zero) return;
      expected.set(type + '/' + dr, [amount, zero]);
      expected.set(type + '/' + cr, [zero, amount]);
    }
    pair('booking_revenue', 'receivable', 'revenue', gross);
    pair('booking_refund', 'sales_returns', 'refund_clearing', refund);
    pair('ota_commission', 'ota_expense', 'receivable', ota);
    pair('deposit_hold', 'deposit_clearing', 'deposit_liability', held);
    pair('deposit_deduction', 'deposit_liability', 'retained_income', retained);
    pair('cleaning_expense', 'operating_expense', 'expense_payable', expense);
    pair('management_commission', 'commission_expense', 'management_payable', fee);
    pair('owner_payout', 'owner_settlement', 'owner_payable', payout);
    if (!expected.size || expected.size !== entries.length) return null;
    let debit = zero, credit = zero;
    for (const row of entries) {
      const key = String(row.entry_type) + '/' + String(row.account_code);
      const match = expected.get(key);
      if (!match || row.currency !== report.currency || match[0] !== cents(row.debit_cents) ||
          match[1] !== cents(row.credit_cents)) return null;
      expected.delete(key);
      debit += match[0];
      credit += match[1];
    }
    return !expected.size && debit === credit ? { debitCents: String(debit), creditCents: String(credit) } : null;
  } catch { return null; }
}

// The owner dashboard requires the complete RC projection, even for a non-OTA stay.
const amountFields = [
  'gross_revenue_cents', 'deposit_hold_cents', 'deposit_retained_cents',
  'management_commission_cents', 'ota_commission_cents', 'booking_refund_cents',
  'operational_expenses_cents', 'owner_payout_cents',
] as const;
export type OwnerStatement = Record<typeof amountFields[number], number> & {
  finance_origin: 'rpc_v2' | 'history_v1';
  booking_id: string; currency: string; balance_difference_cents: number;
  cancellation_penalty_cents: number | null;
};

export function isOwnerStatement(report: unknown, journal: unknown, bookingId: string): report is OwnerStatement {
  if (!report || typeof report !== 'object' || !Array.isArray(journal)) return false;
  const r = report as OwnerStatement;
  const valid = (v: number) => Number.isSafeInteger(v) && v >= 0;
  const confirmed = r.finance_origin === 'rpc_v2' || (r.finance_origin === 'history_v1' &&
    r.booking_refund_cents === 0 && r.ota_commission_cents === 0 && r.cancellation_penalty_cents === null);
  return confirmed && r.booking_id === bookingId && r.balance_difference_cents === 0 &&
    amountFields.every(field => valid(r[field])) &&
    (r.cancellation_penalty_cents === null || valid(r.cancellation_penalty_cents)) &&
    reconcileOwnerJournal(r, journal) !== null;
}
