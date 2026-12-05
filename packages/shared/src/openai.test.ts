import { describe, expect, it } from 'vitest';
import { chatCompletionRequestSchema, requiredCapabilities } from './openai.js';

const base = { model: 'vendor/m', messages: [{ role: 'user', content: 'hi' }] };

describe('chatCompletionRequestSchema', () => {
  it('accepts a minimal request and strips unknown fields', () => {
    const r = chatCompletionRequestSchema.parse({ ...base, metadata: { x: 1 }, store: true });
    expect(r).toEqual(base);
  });

  it('accepts every message role, tools, and response formats', () => {
    const r = chatCompletionRequestSchema.safeParse({
      model: 'm',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'developer', content: [{ type: 'text', text: 'dev' }] },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'what is this?' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
          ],
        },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
      ],
      tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }],
      tool_choice: { type: 'function', function: { name: 'f' } },
      response_format: {
        type: 'json_schema',
        json_schema: { name: 's', schema: { type: 'object' } },
      },
      stream: true,
      stream_options: { include_usage: true },
      reasoning_effort: 'low',
    });
    expect(r.success).toBe(true);
  });

  it.each([
    ['missing model', { messages: base.messages }],
    ['empty messages', { model: 'm', messages: [] }],
    ['n > 1', { ...base, n: 2 }],
    ['temperature out of range', { ...base, temperature: 3 }],
    ['unknown role', { model: 'm', messages: [{ role: 'function', content: 'x' }] }],
    ['tool message without id', { model: 'm', messages: [{ role: 'tool', content: 'x' }] }],
    [
      'bad function name',
      { ...base, tools: [{ type: 'function', function: { name: 'has space' } }] },
    ],
    [
      'unsupported content part',
      {
        model: 'm',
        messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: {} }] }],
      },
    ],
  ])('rejects %s', (_label, body) => {
    expect(chatCompletionRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('requiredCapabilities', () => {
  it('detects tools, vision and JSON mode', () => {
    expect(requiredCapabilities(chatCompletionRequestSchema.parse(base))).toEqual({
      supportsTools: false,
      supportsVision: false,
      supportsJsonMode: false,
    });
    const r = chatCompletionRequestSchema.parse({
      model: 'm',
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x/y.png' } }] },
      ],
      tools: [{ type: 'function', function: { name: 'f' } }],
      response_format: { type: 'json_object' },
    });
    expect(requiredCapabilities(r)).toEqual({
      supportsTools: true,
      supportsVision: true,
      supportsJsonMode: true,
    });
  });
});
