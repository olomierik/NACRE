import { describe, expect, it } from 'vitest';
import { readChunk, takeSseEvents } from './sse';

describe('takeSseEvents', () => {
  it('returns complete events and keeps the partial tail', () => {
    const r = takeSseEvents('data: {"a":1}\n\ndata: {"b":2}\n\ndata: {"c"');
    expect(r.data).toEqual(['{"a":1}', '{"b":2}']);
    expect(r.rest).toBe('data: {"c"');
    const next = takeSseEvents(`${r.rest}:3}\n\ndata: [DONE]\n\n`);
    expect(next.data).toEqual(['{"c":3}', '[DONE]']);
    expect(next.rest).toBe('');
  });

  it('handles CRLF, comments and multi-line data', () => {
    const r = takeSseEvents(': keep-alive\r\n\r\ndata: one\r\ndata: two\r\n\r\n');
    expect(r.data).toEqual(['one\ntwo']);
  });
});

describe('readChunk', () => {
  it('reads content, finish reason, usage and model', () => {
    expect(
      readChunk('{"model":"m","choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}'),
    ).toMatchObject({ content: 'Hi', model: 'm', done: false });
    expect(readChunk('{"choices":[{"delta":{},"finish_reason":"stop"}]}').finishReason).toBe(
      'stop',
    );
    expect(
      readChunk('{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":5}}').usage,
    ).toEqual({ prompt_tokens: 3, completion_tokens: 5 });
  });

  it('recognises [DONE], in-band errors and junk', () => {
    expect(readChunk('[DONE]').done).toBe(true);
    expect(readChunk('{"error":{"message":"boom","code":"upstream_error"}}').error).toEqual({
      message: 'boom',
      code: 'upstream_error',
    });
    expect(readChunk('not json')).toMatchObject({ content: '', done: false, error: null });
  });
});
