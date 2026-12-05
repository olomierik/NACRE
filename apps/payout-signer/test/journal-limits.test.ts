import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkCaps, openJournal, SignerRefusal, type JournalEntry } from '../src/index.js';
import { NOW, payload } from './helpers.js';

const dir = () => mkdtempSync(join(tmpdir(), 'signer-'));
const entry = (batchId: string, totalGrains: string, signedAt: string): JournalEntry => ({
  batchId,
  txid: 'aa'.repeat(32),
  rawTxHex: '00',
  feeGrains: '200',
  totalGrains,
  signedAt,
});

describe('journal', () => {
  it('persists entries, refuses duplicates, and sums a time window', () => {
    const d = join(dir(), 'nested');
    const j = openJournal(d);
    expect(j.get('b1')).toBeUndefined();
    j.add(entry('b1', '100', '2026-12-06T09:00:00Z'));
    j.add(entry('b2', '50', '2026-12-07T09:00:00Z'));
    expect(() => {
      j.add(entry('b1', '1', '2026-12-07T09:30:00Z'));
    }).toThrow(/already/);
    expect(j.signedSince(new Date('2026-12-06T10:00:00Z'))).toBe(50n);
    expect(j.signedSince(new Date('2026-12-01T00:00:00Z'))).toBe(150n);

    const again = openJournal(d);
    expect(again.get('b1')?.totalGrains).toBe('100');
    expect(JSON.parse(readFileSync(join(d, 'journal.json'), 'utf8'))).toMatchObject({ v: 1 });
    expect(statSync(join(d, 'journal.json')).mode & 0o777).toBe(0o600);
  });

  it('fails loudly on an unreadable journal instead of starting empty', () => {
    const d = dir();
    mkdirSync(join(d, 'journal.json'));
    expect(() => openJournal(d)).toThrow();
  });
});

describe('caps', () => {
  const caps = {
    maxPayoutGrains: 200_000_000n,
    maxBatchGrains: 300_000_000n,
    maxDailyGrains: 400_000_000n,
  };
  const code = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      return e instanceof SignerRefusal ? e.code : String(e);
    }
    return 'ok';
  };

  it('enforces per-payout, per-batch and rolling daily caps', () => {
    const j = openJournal(dir());
    expect(
      code(() => {
        checkCaps(payload(), caps, j, NOW);
      }),
    ).toBe('ok');
    expect(
      code(() => {
        checkCaps(payload(), { ...caps, maxPayoutGrains: 100_000_000n }, j, NOW);
      }),
    ).toBe('over_payout_cap');
    expect(
      code(() => {
        checkCaps(payload(), { ...caps, maxBatchGrains: 100_000_000n }, j, NOW);
      }),
    ).toBe('over_batch_cap');
    j.add(entry('old', '390000000', '2026-12-06T09:00:00Z')); // more than 24 h ago
    expect(
      code(() => {
        checkCaps(payload(), caps, j, NOW);
      }),
    ).toBe('ok');
    j.add(entry('recent', '250000000', '2026-12-07T08:00:00Z'));
    expect(
      code(() => {
        checkCaps(payload(), caps, j, NOW);
      }),
    ).toBe('over_daily_cap');
  });
});
