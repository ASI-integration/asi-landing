/**
 * Start only the surviving mount's read. React can clean up and replay an
 * effect in the same turn. No request should start for the discarded mount.
 * Use the signal after decoding as well, since that can outlive the request.
 * Event handlers and mutations must not use this helper.
 */
export function startEffectLoad(read: (signal: AbortSignal) => Promise<void>): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  queueMicrotask(() => {
    if (signal.aborted) return;
    void read(signal).catch((error: unknown) => {
      if (!signal.aborted) throw error;
    });
  });
  return () => controller.abort();
}
