/**
 * Epoch and month arithmetic. An epoch is numbered from the Unix epoch:
 * epoch = floor(unixSeconds / epochSeconds), so every party computes the same number.
 */
import { MONTH_SECONDS } from './terms.js';

export const MINUTE_MS = 60_000;

export function epochOf(at: Date | number, epochSeconds: number): number {
  const ms = typeof at === 'number' ? at : at.getTime();
  return Math.floor(ms / 1000 / epochSeconds);
}

export function epochStart(epoch: number, epochSeconds: number): Date {
  return new Date(epoch * epochSeconds * 1000);
}

export function epochEnd(epoch: number, epochSeconds: number): Date {
  return new Date((epoch + 1) * epochSeconds * 1000);
}

/** The 30-day period a time falls in (uptime and maintenance budgets reset with it). */
export function monthOf(at: Date | number): number {
  const ms = typeof at === 'number' ? at : at.getTime();
  return Math.floor(ms / 1000 / MONTH_SECONDS);
}

export function monthStart(month: number): Date {
  return new Date(month * MONTH_SECONDS * 1000);
}

/** Start of the minute (UTC) a time falls in, as ms. */
export function minuteOf(at: Date | number): number {
  const ms = typeof at === 'number' ? at : at.getTime();
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

/** Minute starts (ms) of an epoch, in order. */
export function epochMinutes(epoch: number, epochSeconds: number): number[] {
  const start = epoch * epochSeconds * 1000;
  return Array.from({ length: epochSeconds / 60 }, (_, i) => start + i * MINUTE_MS);
}
