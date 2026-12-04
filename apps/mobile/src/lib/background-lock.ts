/**
 * Locks the wallet when the app has been in the background for longer than a grace period
 * (short app switches, such as copying an address, keep it unlocked). Fed with React
 * Native's AppState changes. The 5-minute idle lock lives in the shared session.
 */
export const BACKGROUND_GRACE_MS = 60_000;

export type AppStateName = 'active' | 'background' | 'inactive' | 'unknown' | 'extension';

export function createBackgroundLock(opts: {
  lock: () => void;
  now?: () => number;
  graceMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const grace = opts.graceMs ?? BACKGROUND_GRACE_MS;
  let leftAt: number | null = null;
  return {
    onChange(state: AppStateName): void {
      if (state === 'background') {
        leftAt ??= now();
      } else if (state === 'active') {
        if (leftAt !== null && now() - leftAt > grace) opts.lock();
        leftAt = null;
      }
    },
  };
}
