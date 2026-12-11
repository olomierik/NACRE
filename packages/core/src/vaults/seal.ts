/**
 * Sealing: a vault's rules are locked until `sealedUntil`. While sealed, a change is
 * accepted only if it tightens every rule; the same check runs for the agent, the
 * dashboard and the API, so nobody (the owner included) can loosen a live vault.
 */

/** Shortest and longest seal. */
export const MIN_SEAL_SECONDS = 3_600; // 1 hour
export const MAX_SEAL_SECONDS = 30 * 86_400; // 30 days

export function validateSealSeconds(seconds: number): string | undefined {
  if (!Number.isInteger(seconds)) return 'Seal length must be a whole number of seconds';
  if (seconds < MIN_SEAL_SECONDS) return 'A seal lasts at least 1 hour';
  if (seconds > MAX_SEAL_SECONDS) return 'A seal lasts at most 30 days';
  return undefined;
}

export type VaultPhase = 'draft' | 'sealed' | 'ended';

/** Draft until sealed; sealed until `sealedUntil`; ended afterwards. */
export function vaultPhase(
  v: { sealedAt: Date | null; sealedUntil: Date | null },
  now: Date,
): VaultPhase {
  if (!v.sealedAt || !v.sealedUntil) return 'draft';
  return now.getTime() < v.sealedUntil.getTime() ? 'sealed' : 'ended';
}

/** One rule a proposed change would loosen. */
export interface Loosening {
  field: string;
  from: string;
  to: string;
}

/** Collects loosenings while comparing two rule sets. */
export class LooseningCollector {
  readonly items: Loosening[] = [];

  add(field: string, from: unknown, to: unknown): void {
    this.items.push({ field, from: show(from), to: show(to) });
  }

  /** Upper bound (a limit): removing it or raising it loosens. `undefined` = no limit. */
  max(field: string, from: bigint | number | undefined, to: bigint | number | undefined): void {
    if (from === undefined) return;
    if (to === undefined || to > from) this.add(field, from, to ?? 'none');
  }

  /** Upper bound where 0 means "off" (unlimited). */
  maxOrOff(field: string, from: number, to: number): void {
    if (from === 0) return;
    if (to === 0 || to > from) this.add(field, from, to === 0 ? 'off' : to);
  }

  /** Lower bound (a wait, a minimum): lowering or removing it loosens. */
  min(field: string, from: number | undefined, to: number | undefined): void {
    if (from === undefined) return;
    if (to === undefined || to < from) this.add(field, from, to ?? 'none');
  }

  /** Allow list: a present list may only shrink. `undefined` = everything allowed. */
  allowList(
    field: string,
    from: readonly string[] | undefined,
    to: readonly string[] | undefined,
    eq: Eq = same,
  ): void {
    if (from === undefined) return;
    if (to === undefined) {
      this.add(field, from, 'anything');
      return;
    }
    const extra = to.filter((t) => !from.some((f) => eq(f, t)));
    if (extra.length > 0) this.add(field, from, to);
  }

  /** Deny list: may only grow. */
  denyList(
    field: string,
    from: readonly string[] | undefined,
    to: readonly string[] | undefined,
    eq: Eq = same,
  ): void {
    const removed = (from ?? []).filter((f) => !(to ?? []).some((t) => eq(f, t)));
    if (removed.length > 0) this.add(field, from ?? [], to ?? []);
  }

  /** A switch that, once on, must stay on. */
  stayOn(field: string, from: boolean | undefined, to: boolean | undefined): void {
    if (from === true && to !== true) this.add(field, true, to ?? false);
  }
}

type Eq = (a: string, b: string) => boolean;
const same: Eq = (a, b) => a.toLowerCase() === b.toLowerCase();

function show(v: unknown): string {
  if (Array.isArray(v)) return v.length === 0 ? '[]' : v.join(', ');
  if (typeof v === 'bigint') return v.toString();
  return String(v);
}
