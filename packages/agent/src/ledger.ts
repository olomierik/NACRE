/**
 * In-memory spend ledger for the local policy pre-check. Pending payments count as spent
 * (conservative); failed ones are removed. The AetherPay API keeps the authoritative ledger.
 */
import { PERIOD_SECONDS, PERIODS, type UsageSnapshot } from '@aetherpay/core';

interface Entry {
  id: number;
  at: number;
  micros: bigint;
}

const MAX_WINDOW_MS = PERIOD_SECONDS.monthly * 1000;

export class LocalLedger {
  private entries: Entry[] = [];
  private total = 0n;
  private nextId = 1;

  constructor(private readonly now: () => number = Date.now) {}

  /** Records a pending or settled payment and returns a handle to undo it. */
  add(micros: bigint): number {
    const id = this.nextId++;
    this.entries.push({ id, at: this.now(), micros });
    this.total += micros;
    this.prune();
    return id;
  }

  /** Removes a payment that did not happen (failed before or at settlement). */
  remove(id: number): void {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return;
    const [e] = this.entries.splice(idx, 1);
    if (e) this.total -= e.micros;
  }

  snapshot(windows: number[] = []): UsageSnapshot {
    const now = this.now();
    const spentMicros: UsageSnapshot['spentMicros'] = { total: this.total };
    for (const p of PERIODS) {
      const since = now - PERIOD_SECONDS[p] * 1000;
      spentMicros[p] = this.entries.reduce((s, e) => (e.at > since ? s + e.micros : s), 0n);
    }
    const requestCounts: Record<number, number> = {};
    for (const w of windows) {
      const since = now - w * 1000;
      requestCounts[w] = this.entries.filter((e) => e.at > since).length;
    }
    return { spentMicros, requestCounts };
  }

  private prune(): void {
    const cutoff = this.now() - MAX_WINDOW_MS;
    if (this.entries.length > 0 && (this.entries[0]?.at ?? cutoff) < cutoff) {
      this.entries = this.entries.filter((e) => e.at >= cutoff);
    }
  }
}
