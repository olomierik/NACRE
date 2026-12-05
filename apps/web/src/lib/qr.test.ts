import { describe, expect, it } from 'vitest';
import { toSafeSvgDataUrl } from './qr';

describe('toSafeSvgDataUrl', () => {
  it('encodes raw SVG behind the supabase-js prefix', () => {
    const url = toSafeSvgDataUrl('data:image/svg+xml;utf-8,<svg fill="#000"></svg>');
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(url).not.toContain('#');
    expect(decodeURIComponent(url.split(',')[1] ?? '')).toBe('<svg fill="#000"></svg>');
  });

  it('leaves other values untouched', () => {
    expect(toSafeSvgDataUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });
});
