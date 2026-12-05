import { describe, expect, it, vi } from 'vitest';
import { createBackgroundLock } from './background-lock';
import { passwordProblem, pickWordsToConfirm } from './password';
import { qrPath } from './qr';
import { installRandom, missingGlobals } from './runtime';

describe('background lock', () => {
  it('locks only after more than the grace period in the background', () => {
    let t = 0;
    const lock = vi.fn();
    const bl = createBackgroundLock({ lock, now: () => t, graceMs: 1000 });
    bl.onChange('background');
    t = 1000;
    bl.onChange('active');
    expect(lock).not.toHaveBeenCalled();
    bl.onChange('inactive');
    bl.onChange('background');
    t = 1500;
    bl.onChange('background'); // repeated events keep the first time
    t = 2001;
    bl.onChange('active');
    expect(lock).toHaveBeenCalledTimes(1);
    bl.onChange('active');
    expect(lock).toHaveBeenCalledTimes(1);
  });
});

describe('password rules', () => {
  it('matches the web wallet', () => {
    expect(passwordProblem('short', 'short')).toMatch(/at least 12/);
    expect(passwordProblem('x'.repeat(129), 'x'.repeat(129))).toMatch(/at most 128/);
    expect(passwordProblem('aaaaaaaaaaaaaab', 'aaaaaaaaaaaaaab')).toMatch(/repetitive/);
    expect(passwordProblem('a long test password', 'a long test passwerd')).toMatch(/match/);
    expect(passwordProblem('a long test password', 'a long test password')).toBeNull();
  });

  it('picks three distinct sorted positions', () => {
    for (let i = 0; i < 20; i++) {
      const p = pickWordsToConfirm(12);
      expect(new Set(p).size).toBe(3);
      expect(p).toEqual([...p].sort((a, b) => a - b));
      expect(p.every((n) => n >= 0 && n < 12)).toBe(true);
    }
    let n = 0;
    const seq = (b: Uint32Array) => {
      b[0] = [5, 5, 1, 13, 14][n++] ?? 0;
      return b;
    };
    // Repeats (5, and 13 → 1) are skipped until three distinct positions are found.
    expect(pickWordsToConfirm(12, seq)).toEqual([1, 2, 5]);
  });
});

describe('qr', () => {
  it('draws a square grid with an empty border', () => {
    const { path, size } = qrPath(
      'rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55',
    );
    expect(size).toBeGreaterThan(21);
    expect(path.startsWith('M2 2h1v1h-1z')).toBe(true);
    expect(path).not.toMatch(/M[01] |M\d+ [01]h/);
  });
});

describe('runtime', () => {
  it('adds getRandomValues only when missing and reports gaps', () => {
    const fill = <T extends Uint8Array | Uint16Array | Uint32Array>(a: T) => a;
    const bare: Parameters<typeof missingGlobals>[0] = {};
    expect(missingGlobals(bare)).toEqual(['crypto.getRandomValues', 'TextEncoder', 'TextDecoder']);
    installRandom(bare, fill);
    expect(bare.crypto?.getRandomValues).toBe(fill);
    expect(missingGlobals({ ...bare, TextEncoder, TextDecoder })).toEqual([]);
    const own = { crypto: { getRandomValues: () => 1 } };
    installRandom(own, fill);
    expect(own.crypto.getRandomValues).not.toBe(fill);
  });
});
