export interface ChatRequestSpec {
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  temperature?: number;
  maxTokens?: number;
}

export interface CodeSnippet {
  id: string;
  label: string;
  code: string;
}

const indent = (s: string, n: number) =>
  s
    .split('\n')
    .map((l, i) => (i === 0 ? l : ' '.repeat(n) + l))
    .join('\n');

/**
 * The same request as code, for the playground's "Get code". Values go through
 * JSON.stringify so quotes and newlines in prompts stay valid in every language.
 */
export function requestSnippets(baseUrl: string, spec: ChatRequestSpec): CodeSnippet[] {
  const v1 = `${baseUrl.replace(/\/+$/, '')}/v1`;
  const body: Record<string, unknown> = { model: spec.model, messages: spec.messages };
  if (spec.temperature !== undefined) body.temperature = spec.temperature;
  if (spec.maxTokens !== undefined) body.max_tokens = spec.maxTokens;

  const messagesJson = JSON.stringify(spec.messages, null, 2);
  const extraPy = [
    spec.temperature !== undefined ? `    temperature=${String(spec.temperature)},` : null,
    spec.maxTokens !== undefined ? `    max_tokens=${String(spec.maxTokens)},` : null,
  ].filter((l) => l !== null);
  const extraJs = [
    spec.temperature !== undefined ? `  temperature: ${String(spec.temperature)},` : null,
    spec.maxTokens !== undefined ? `  max_tokens: ${String(spec.maxTokens)},` : null,
  ].filter((l) => l !== null);

  // Single quotes in a shell-quoted body must be closed, escaped and reopened.
  const shellBody = JSON.stringify(body, null, 2).replace(/'/g, `'\\''`);

  return [
    {
      id: 'python',
      label: 'Python',
      code: [
        'import os',
        'from openai import OpenAI',
        '',
        `client = OpenAI(base_url=${JSON.stringify(v1)}, api_key=os.environ["NACRE_API_KEY"])`,
        '',
        'resp = client.chat.completions.create(',
        `    model=${JSON.stringify(spec.model)},`,
        // JSON is valid Python for strings/lists/dicts of strings.
        `    messages=${indent(messagesJson, 4)},`,
        ...extraPy,
        ')',
        'print(resp.choices[0].message.content)',
      ].join('\n'),
    },
    {
      id: 'node',
      label: 'Node.js',
      code: [
        'import OpenAI from "openai";',
        '',
        `const client = new OpenAI({ baseURL: ${JSON.stringify(v1)}, apiKey: process.env.NACRE_API_KEY });`,
        '',
        'const resp = await client.chat.completions.create({',
        `  model: ${JSON.stringify(spec.model)},`,
        `  messages: ${indent(messagesJson, 2)},`,
        ...extraJs,
        '});',
        'console.log(resp.choices[0].message.content);',
      ].join('\n'),
    },
    {
      id: 'curl',
      label: 'curl',
      code: [
        `curl ${v1}/chat/completions \\`,
        '  -H "Authorization: Bearer $NACRE_API_KEY" \\',
        '  -H "Content-Type: application/json" \\',
        `  -d '${shellBody}'`,
      ].join('\n'),
    },
  ];
}
