import { describe, expect, it } from 'vitest';
import { tokenizeLine } from './highlight';

describe('tokenizeLine', () => {
  it('round-trips the original text', () => {
    const line = `client = OpenAI(base_url="https://x/v1", api_key='k')  # note`;
    expect(
      tokenizeLine(line)
        .map((t) => t.text)
        .join(''),
    ).toBe(line);
  });

  it('classifies strings, comments and keywords', () => {
    const kinds = tokenizeLine('import x from "y" // hi').map((t) => t.kind);
    expect(kinds).toContain('keyword');
    expect(kinds).toContain('string');
    expect(kinds.at(-1)).toBe('comment');
  });
});
