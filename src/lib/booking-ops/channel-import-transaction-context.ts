import { AsyncLocalStorage } from 'node:async_hooks';
import { registerImportTransactionAccessor, type ImportTransactionContext } from './channel-import-transaction-access';
export { currentImportTransaction, type ImportTransactionContext, type TransactionDatabase } from './channel-import-transaction-access';

// Only the server-side transaction runner may install this context. A closed
// context is retained for detached async work, so it cannot fall back to REST.
const storage = new AsyncLocalStorage<ImportTransactionContext>();
registerImportTransactionAccessor(() => storage.getStore());
export const runInImportTransaction = <T>(context: ImportTransactionContext, fn: () => Promise<T>) => storage.run(context, fn);
