import { describe, expect, it } from 'vitest';
import { formatContext } from './format';

describe('formatContext', () => {
  it('formats context windows compactly', () => {
    expect(formatContext(1_048_576)).toBe('1M');
    expect(formatContext(1_500_000)).toBe('1.5M');
    expect(formatContext(400_000)).toBe('400K');
    expect(formatContext(32_768)).toBe('33K');
  });
});
