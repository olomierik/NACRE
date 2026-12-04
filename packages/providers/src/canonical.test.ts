import { describe, expect, it } from 'vitest';
import { canonicalChunk, canonicalCompletion, canonicalUsage } from './canonical.js';

// Shaped like a real OpenRouter response (fields seen on a live call, 2026-12-04).
const openRouterUsage = {
  prompt_tokens: 68,
  completion_tokens: 32,
  total_tokens: 100,
  cost: 0.00002524,
  is_byok: false,
  prompt_tokens_details: {
    cached_tokens: 0,
    cache_write_tokens: 0,
    audio_tokens: 0,
    video_tokens: 0,
  },
  cost_details: {
    upstream_inference_cost: 0.00002524,
    upstream_inference_prompt_cost: 0.0000102,
    upstream_inference_completions_cost: 0.00001504,
  },
  completion_tokens_details: { reasoning_tokens: 26, image_tokens: 0, audio_tokens: 0 },
};

describe('canonicalUsage', () => {
  it('keeps only OpenAI usage fields', () => {
    expect(canonicalUsage(openRouterUsage)).toEqual({
      prompt_tokens: 68,
      completion_tokens: 32,
      total_tokens: 100,
      prompt_tokens_details: { cached_tokens: 0, audio_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 26, audio_tokens: 0 },
    });
  });

  it('fills total_tokens and drops non-numeric or missing details', () => {
    expect(
      canonicalUsage({ prompt_tokens: 3, completion_tokens: 4, prompt_tokens_details: { x: 1 } }),
    ).toEqual({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 });
    expect(canonicalUsage(null)).toBeUndefined();
    expect(canonicalUsage('5')).toBeUndefined();
  });
});

describe('canonicalCompletion', () => {
  it('strips provider-specific fields from the response, choices and message', () => {
    const out = canonicalCompletion({
      id: 'gen-123',
      provider: 'Alibaba',
      object: 'chat.completion',
      created: 1,
      model: 'qwen/qwen3.8-flash',
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          native_finish_reason: 'stop',
          logprobs: null,
          message: {
            role: 'assistant',
            content: 'Nacre works',
            refusal: null,
            reasoning: 'thinking…',
            reasoning_details: [{ type: 'reasoning.text' }],
          },
        },
      ],
      usage: openRouterUsage,
    });
    const text = JSON.stringify(out);
    for (const leaked of [
      'provider',
      'Alibaba',
      'cost',
      'is_byok',
      'native_finish_reason',
      'reasoning"',
    ])
      expect(text).not.toContain(leaked);
    expect(out.choices[0]?.message).toEqual({
      role: 'assistant',
      content: 'Nacre works',
      refusal: null,
    });
    expect(out.usage?.completion_tokens_details).toEqual({ reasoning_tokens: 26, audio_tokens: 0 });
  });

  it('keeps tool calls intact', () => {
    const tool_calls = [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }];
    const out = canonicalCompletion({
      id: 'x',
      object: 'chat.completion',
      created: 1,
      model: 'm',
      choices: [
        {
          index: 0,
          finish_reason: 'tool_calls',
          message: { role: 'assistant', content: null, tool_calls },
        },
      ],
    });
    expect(out.choices[0]?.message.tool_calls).toEqual(tool_calls);
    expect(out.usage).toBeUndefined();
  });
});

describe('canonicalChunk', () => {
  it('strips extras from deltas and keeps the null usage marker', () => {
    const out = canonicalChunk({
      id: 'gen-1',
      provider: 'Alibaba',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [
        {
          index: 0,
          finish_reason: null,
          delta: { role: 'assistant', content: 'Hi', reasoning: 'x' },
        },
      ],
      usage: null,
    });
    expect(out).toEqual({
      id: 'gen-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [{ index: 0, finish_reason: null, delta: { role: 'assistant', content: 'Hi' } }],
      usage: null,
    });
  });

  it('cleans the final usage chunk', () => {
    const out = canonicalChunk({
      id: 'g',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'm',
      choices: [],
      usage: openRouterUsage,
    });
    expect(JSON.stringify(out)).not.toContain('cost');
    expect(out.usage?.total_tokens).toBe(100);
  });
});
