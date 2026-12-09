// Shared module: deliberately contains no Node.js imports. The server-side
// transaction context installs the accessor before entering a transaction.
// Client bundles and ordinary callers have no active transaction.
export type TransactionDatabase = { from(table: string): unknown; rpc(name: string, args?: Record<string, unknown>): Promise<unknown> };
export type ImportTransactionContext = { database: TransactionDatabase; assertActive(): void; fail(error: unknown): never };
let resolveTransaction: (() => ImportTransactionContext | undefined) | undefined;
export function registerImportTransactionAccessor(accessor: () => ImportTransactionContext | undefined): void {
  if (typeof window !== 'undefined') throw Error('import_tx_server_only');
  if (resolveTransaction && resolveTransaction !== accessor) throw Error('import_tx_accessor_already_registered');
  resolveTransaction = accessor;
}
export function currentImportTransaction(): ImportTransactionContext | undefined {
  return resolveTransaction?.();
}

/** Escalate a domain failure result even if the caller would normally tolerate it.
 * Standalone Booking Ops preserves its existing result contract. In a snapshot
 * transaction, poison the context before throwing so catching cannot commit.
 */
export function requireImportStep<T>(result:T,step:string):T {
 const context=currentImportTransaction();
 if(context&&result&&typeof result==='object'&&'ok' in result&&result.ok===false)return context.fail(Error('import_tx_domain_step_failed:'+step));
 return result;
}
