import { describe, expect, it } from 'vitest';
import { niceMax } from './bar-chart';

describe('niceMax', () => {
  it('rounds up to 1, 2, 2.5 or 5 × 10^k', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(0.7)).toBe(1);
    expect(niceMax(13)).toBe(20);
    expect(niceMax(21)).toBe(25);
    expect(niceMax(26)).toBe(50);
    expect(niceMax(133_696)).toBe(200_000);
    expect(niceMax(600)).toBe(1000);
  });
});
