import type { Snippet } from './code-window';

/** Quick-start snippets. `baseUrl` comes from config, never a hard-coded domain. */
export function quickstartSnippets(baseUrl: string): Snippet[] {
  const v1 = `${baseUrl.replace(/\/+$/, '')}/v1`;
  return [
    {
      id: 'python',
      label: 'Python',
      highlight: [4, 5],
      code: `from openai import OpenAI

client = OpenAI(
    base_url="${v1}",
    api_key="nk_live_…",
)

resp = client.chat.completions.create(
    model="auto-cheap",  # or any model id from the catalogue
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)`,
    },
    {
      id: 'node',
      label: 'Node.js',
      highlight: [4, 5],
      code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${v1}",
  apiKey: process.env.NACRE_API_KEY,
});

const resp = await client.chat.completions.create({
  model: "auto-cheap", // or any model id from the catalogue
  messages: [{ role: "user", content: "Hello!" }],
});
console.log(resp.choices[0].message.content);`,
    },
    {
      id: 'curl',
      label: 'curl',
      highlight: [1, 2],
      code: `curl ${v1}/chat/completions \\
  -H "Authorization: Bearer $NACRE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto-cheap",
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`,
    },
  ];
}
