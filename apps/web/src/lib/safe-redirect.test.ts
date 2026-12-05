import { describe, expect, it } from 'vitest';
import { safeNextPath } from './safe-redirect';

describe('safeNextPath', () => {
  it('keeps relative paths', () => {
    expect(safeNextPath('/dashboard/keys')).toBe('/dashboard/keys');
    expect(safeNextPath('/dashboard?tab=1')).toBe('/dashboard?tab=1');
  });

  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    '/a\nb',
  ])('rejects %s', (bad) => {
    expect(safeNextPath(bad)).toBe('/dashboard');
  });

  it('falls back when missing', () => {
    expect(safeNextPath(null)).toBe('/dashboard');
    expect(safeNextPath(undefined, '/')).toBe('/');
  });
});
