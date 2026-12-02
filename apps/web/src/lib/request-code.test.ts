import { describe, expect, it } from 'vitest';
import { requestSnippets } from './request-code';

const spec = {
  model: 'auto-cheap',
  messages: [
    { role: 'system' as const, content: 'Be "brief".' },
    { role: 'user' as const, content: "It's\nmultiline" },
  ],
  temperature: 0.7,
  maxTokens: 256,
};

describe('requestSnippets', () => {
  const [py, node, curl] = requestSnippets('http://localhost:4000/', spec);

  it('targets /v1 and reads the key from the environment', () => {
    for (const s of [py, node, curl]) {
      expect(s?.code).toContain('http://localhost:4000/v1');
      expect(s?.code).toContain('NACRE_API_KEY');
      expect(s?.code).not.toContain('nk_live_');
    }
  });

  it('escapes prompts safely in every language', () => {
    expect(py?.code).toContain('"content": "Be \\"brief\\"."');
    expect(node?.code).toContain('"content": "It\'s\\nmultiline"');
    // The curl body survives shell single-quoting and parses back to the same request.
    const quoted = /-d '([\s\S]*)'$/.exec(curl?.code ?? '')?.[1] ?? '';
    const body = JSON.parse(quoted.replace(/'\\''/g, "'")) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'auto-cheap',
      messages: spec.messages,
      temperature: 0.7,
      max_tokens: 256,
    });
  });

  it('includes optional parameters only when set', () => {
    const [p, n] = requestSnippets('https://api.example', { model: 'm', messages: [] });
    expect(p?.code).not.toContain('temperature');
    expect(n?.code).not.toContain('max_tokens');
  });
});
