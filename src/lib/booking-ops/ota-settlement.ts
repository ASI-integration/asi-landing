// Read-only OTA comparison. A complete statement and independent payout evidence
// cover exactly the same scope and cutoff. No entries are posted here.
export type OtaScope = { accountId:string; propertyId:string; channel:string; currency:string };
type Amounts = { reference:string; status:'booked'|'cancelled'; gross:number; refund:number; commission:number };
export type ExpectedStay = Amounts & { dueAt:string };
export type OtaLine = Amounts & { payout:number; debt:number };
export type Transfer = { reference:string; transferId:string; amount:number };
export type Snapshot<T> = OtaScope & { complete:true; asOf:string; rows:readonly T[] };
// The bank confirms one transfer total. Allocation comes separately from the OTA remittance.
// Never spread an unexplained difference over the bookings.
export type BatchPayment = { transferId:string; amount:number };
export type PayoutSplit = BatchPayment & { parts:readonly {reference:string; amount:number}[] };
const money = (n:number) => Number.isSafeInteger(n) && n>=0;
const valid = (s:string) => typeof s==='string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(s);
const utc = (s:string) => typeof s==='string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s;

export function reconcileOta(expected:Snapshot<ExpectedStay>, statement:Snapshot<OtaLine>, bank:Snapshot<Transfer>) {
  const keys=['accountId','propertyId','channel','currency','asOf'] as const;
  if (!keys.every(k=>valid(expected[k])) || !/^[A-Z]{3}$/.test(expected.currency) || !utc(expected.asOf) ||
    ![expected,statement,bank].every(x=>x.complete===true && Array.isArray(x.rows) &&
      keys.every(k=>x[k]===expected[k]))) throw Error('statement_scope_or_cutoff');
  function index<T extends Amounts>(rows:readonly T[]) {
    const byId=new Map<string,T>();
    for (const r of rows) {
      if (!valid(r.reference) || byId.has(r.reference) || !['booked','cancelled'].includes(r.status) ||
        ![r.gross,r.refund,r.commission].every(money) || r.refund>r.gross) throw Error('invalid_or_duplicate_booking');
      byId.set(r.reference,r);
    }
    return byId;
  }
  const local=index(expected.rows), remote=index(statement.rows), paid=new Map<string,number>(), ids=new Set<string>();
  for (const t of bank.rows) {
    const value=(paid.get(t.reference)??0)+t.amount;
    if (!valid(t.reference)|| !valid(t.transferId)|| ids.has(t.transferId)|| !money(t.amount)|| !money(value))
      throw Error('unconfirmed_transfer');
    ids.add(t.transferId);
    paid.set(t.reference,value);
  }
  const rows=Array.from(new Set([...local.keys(),...remote.keys(),...paid.keys()])).sort().map(reference=>{
    const a=local.get(reference), b=remote.get(reference), payout=paid.get(reference)??0;
    const differences:string[]=[];
    if (!a) differences.push('missing_local');
    if (!b) differences.push('missing_ota');
    if (b && (!money(b.payout)|| !money(b.debt))) throw Error('invalid_statement');
    if (a && (!utc(a.dueAt)|| a.commission>a.gross-a.refund)) throw Error('invalid_terms');
    if (a && b) for (const k of ['status','gross','refund','commission'] as const)
      if (a[k]!==b[k]) differences.push(k);
    if (b && payout!==b.payout) differences.push('payout');
    const net=a ? a.gross-a.refund-a.commission : null;
    const outstanding=net===null ? null : net-payout;
    if (outstanding!==null && outstanding<0) differences.push('overpaid');
    if (b && outstanding!==null && b.debt!==Math.max(0,outstanding)) differences.push('debt');
    if (a && outstanding!==null && outstanding>0 && a.dueAt<=expected.asOf) differences.push('overdue');
    return {reference,net,payout,outstanding,differences,expected:a,statement:b};
  });
  return {status:rows.some(r=>r.differences.length)?'review' as const:
    rows.some(r=>r.outstanding)?'pending' as const:'matched' as const,rows,asOf:expected.asOf};
}

export function reconcileBatch(expected:Snapshot<ExpectedStay>, statement:Snapshot<OtaLine>,
  allocations:Snapshot<PayoutSplit>, bank:Snapshot<BatchPayment>) {
  for (const packet of [allocations,bank]) {
    if (packet.complete!==true || !Array.isArray(packet.rows) ||
        (['accountId','propertyId','currency','channel','asOf'] as const).some(k=>packet[k]!==expected[k]))
      throw Error('batch_scope_or_cutoff');
  }
  const paid=new Map<string,number>(), batches=new Set<string>(), transfers:Transfer[]=[];
  for (const row of bank.rows) {
    if (!valid(row.transferId) || !money(row.amount) || paid.has(row.transferId)) throw Error('bank_line_ambiguous');
    paid.set(row.transferId,row.amount);
  }
  const exceptions:{transferId:string;reason:string;difference?:number}[]=[];
  for (const batch of allocations.rows) {
    const id=batch.transferId;
    if (!valid(id) || !money(batch.amount) || batches.has(id) || !Array.isArray(batch.parts) || !batch.parts.length)
      throw Error('allocation_ambiguous');
    batches.add(id);
    const seen=new Set<string>();
    let total=0;
    for (const part of batch.parts) {
      if (!valid(part.reference) || seen.has(part.reference) || !money(part.amount) || !money(total+=part.amount))
        throw Error('allocation_invalid');
      seen.add(part.reference);
    }
    const value=paid.get(id);
    if (total!==batch.amount) exceptions.push({transferId:id,reason:'split_mismatch',difference:total-batch.amount});
    else if (value===undefined) exceptions.push({transferId:id,reason:'not_cleared'});
    else if (value!==total) exceptions.push({transferId:id,reason:'bank_mismatch',difference:value-total});
    else for (const part of batch.parts) transfers.push({...part,transferId:String(transfers.length)});
    paid.delete(id);
  }
  for (const id of paid.keys()) exceptions.push({transferId:id,reason:'unallocated'});
  const report=reconcileOta(expected,statement,{...bank,rows:transfers});
  return {...report,status:exceptions.length?'review' as const:report.status,exceptions};
}
