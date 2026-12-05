import { describe, expect, it } from 'vitest';
import { emptyReplyNote, finishLabel } from './playground';

describe('emptyReplyNote', () => {
  it('explains a reply that ran out of tokens before any text', () => {
    const note = emptyReplyNote('length', 50);
    expect(note).toContain('all 50 output tokens');
    expect(note).toContain('Max output tokens');
  });

  it('copes with unknown usage and other finish reasons', () => {
    expect(emptyReplyNote('length', null)).toContain('its output budget');
    expect(emptyReplyNote('content_filter', 3)).toContain('filtered');
    expect(emptyReplyNote('tool_calls', 3)).toContain('tool');
    expect(emptyReplyNote('stop', 0)).toBe('The model returned no text.');
    expect(emptyReplyNote(null, null)).toBe('The model returned no text.');
  });
});

describe('finishLabel', () => {
  it('labels only the reasons worth calling out', () => {
    expect(finishLabel('length')).toBe('hit max tokens');
    expect(finishLabel('stopped')).toBe('stopped');
    expect(finishLabel('content_filter')).toBe('filtered');
    expect(finishLabel('stop')).toBeNull();
    expect(finishLabel(null)).toBeNull();
  });
});
