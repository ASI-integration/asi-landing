/** Start external work after React has committed. A replaced effect (including
 * a Strict Mode rehearsal) must not send a request or leave listeners behind.
 * Preserve the caller's cleanup, error handling and polling interval. */
export function afterCommit(setup: () => void | (() => void)): () => void {
  let disposed = false;
  let cleanup: void | (() => void);
  queueMicrotask(() => {
    if (!disposed) cleanup = setup();
  });
  return () => {
    if (disposed) return;
    disposed = true;
    if (typeof cleanup === 'function') cleanup();
  };
}
