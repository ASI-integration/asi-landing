import { useSyncExternalStore } from 'react';

// Sample the wall clock on the same renders as before. React may read the
// snapshot repeatedly during a commit. Never start a timer or poll a provider.
const noTimer = () => () => {};
function clockSnapshot() {
  let sample: number | undefined;
  return () => (sample ??= Date.now());
}
export function useRenderTime(): number {
  const snapshot = clockSnapshot();
  return useSyncExternalStore(noTimer, snapshot, snapshot);
}
