/**
 * Announced maintenance does not count against a guarantee: it must be published at least
 * 24 hours ahead and is limited to 4 hours per 30-day month.
 */
import { monthOf } from './epochs.js';

export const MAINTENANCE_NOTICE_MS = 24 * 3_600_000;
export const MAINTENANCE_MONTHLY_MS = 4 * 3_600_000;

export interface Window {
  start: number;
  end: number;
}

export function validateMaintenance(
  existing: readonly Window[],
  next: Window,
  now: number,
): string | undefined {
  if (!(next.end > next.start)) return 'The window must end after it starts';
  if (next.start < now + MAINTENANCE_NOTICE_MS)
    return 'Maintenance must be announced at least 24 hours ahead';
  if (monthOf(next.start) !== monthOf(next.end - 1))
    return 'A window cannot span two 30-day periods; split it';
  const month = monthOf(next.start);
  const used = existing
    .filter((w) => monthOf(w.start) === month)
    .reduce((n, w) => n + (w.end - w.start), 0);
  if (used + (next.end - next.start) > MAINTENANCE_MONTHLY_MS)
    return 'At most 4 hours of maintenance per 30-day period';
  if (existing.some((w) => next.start < w.end && w.start < next.end))
    return 'Overlaps an announced window';
  return undefined;
}
