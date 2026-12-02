import { describe, expect, it } from 'vitest';
import { ewma } from './stats.js';

describe('ewma', () => {
  it('seeds with the first sample, then smooths', () => {
    expect(ewma(null, 100)).toBe(100);
    expect(ewma(100, 200)).toBe(120);
    expect(ewma(100, 200, 0.5)).toBe(150);
  });
});
