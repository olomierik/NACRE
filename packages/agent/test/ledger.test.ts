import { describe, expect, it } from 'vitest';
import { LocalLedger } from '../src/index.js';

describe('LocalLedger', () => {
  it('tracks rolling windows, counts and removals', () => {
    let t = 0;
    const l = new LocalLedger(() => t);
    const a = l.add(100n);
    t = 30 * 60_000; // +30 min
    l.add(50n);
    expect(l.snapshot([3600]).spentMicros).toMatchObject({
      hourly: 150n,
      daily: 150n,
      total: 150n,
    });
    expect(l.snapshot([3600]).requestCounts).toEqual({ 3600: 2 });
    t = 61 * 60_000; // first entry is now outside the hour
    expect(l.snapshot().spentMicros.hourly).toBe(50n);
    l.remove(a);
    l.remove(999);
    expect(l.snapshot().spentMicros.total).toBe(50n);
  });

  it('prunes entries older than 30 days but keeps the lifetime total', () => {
    let t = 0;
    const l = new LocalLedger(() => t);
    l.add(10n);
    t = 31 * 86_400_000;
    l.add(5n);
    expect(l.snapshot().spentMicros).toMatchObject({ monthly: 5n, total: 15n });
  });
});
