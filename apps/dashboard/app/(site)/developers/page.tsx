import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';
import { API_URL, CONNECTOR_URL } from '@/lib/skills';

export const metadata: Metadata = { title: 'Developers' };

const MCP = `${API_URL}/mcp`;

/**
 * Snippets follow each framework's own docs (read 2026-12-12):
 * - Claude Code: `claude mcp add --transport http` (Anthropic docs)
 * - OpenAI Agents SDK, Python: MCPServerStreamableHttp(params={"url", "headers"})
 *   https://openai.github.io/openai-agents-python/mcp/
 * - OpenAI Agents SDK, TypeScript: new MCPServerStreamableHttp({ url, name })
 *   https://openai.github.io/openai-agents-js/guides/mcp/
 * - Vercel AI SDK: createMCPClient({ transport: { type: 'http', url, headers } }) from @ai-sdk/mcp
 *   https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools
 * - LangChain: MultiServerMCPClient({..., "transport": "http", "url", "headers"})
 *   https://github.com/langchain-ai/langchain-mcp-adapters
 * - CrewAI: MCPServerAdapter({"url", "transport": "streamable-http"})
 *   https://docs.crewai.com/en/mcp/streamable-http
 */
const SNIPPETS: { name: string; lang: string; code: string; note?: string }[] = [
  {
    name: 'Claude Code',
    lang: 'shell',
    code: `claude mcp add --transport http privex ${MCP} \\
  --header "Authorization: Bearer ap_ak_…"`,
  },
  {
    name: 'OpenAI Agents SDK (Python)',
    lang: 'python',
    code: `from agents import Agent, Runner
from agents.mcp import MCPServerStreamableHttp

async with MCPServerStreamableHttp(
    name="privex",
    params={"url": "${MCP}",
            "headers": {"Authorization": f"Bearer {AETHERPAY_AGENT_KEY}"}},
) as privex:
    agent = Agent(name="Buyer", instructions="Stay inside the vault rules.",
                  mcp_servers=[privex])
    result = await Runner.run(agent, "What may I still spend today?")`,
  },
  {
    name: 'OpenAI Agents SDK (TypeScript)',
    lang: 'ts',
    code: `import { Agent, run, MCPServerStreamableHttp } from '@openai/agents';

const privex = new MCPServerStreamableHttp({ url: '${MCP}', name: 'privex' });
await privex.connect();
const agent = new Agent({ name: 'Buyer', mcpServers: [privex] });
const result = await run(agent, 'How reliable was api.example.com this month?');
await privex.close();`,
    note: 'Public tools need no key. For the agent tools, pass the Authorization header through the requestInit option (see the SDK docs).',
  },
  {
    name: 'Vercel AI SDK',
    lang: 'ts',
    code: `import { createMCPClient } from '@ai-sdk/mcp';

const mcp = await createMCPClient({
  transport: {
    type: 'http',
    url: '${MCP}',
    headers: { Authorization: \`Bearer \${process.env.AETHERPAY_AGENT_KEY}\` },
  },
});
const tools = await mcp.tools(); // pass to generateText / streamText`,
  },
  {
    name: 'LangChain',
    lang: 'python',
    code: `from langchain_mcp_adapters.client import MultiServerMCPClient

client = MultiServerMCPClient({
    "privex": {
        "transport": "http",
        "url": "${MCP}",
        "headers": {"Authorization": f"Bearer {AETHERPAY_AGENT_KEY}"},
    }
})
tools = await client.get_tools()`,
    note: 'langchain-mcp-adapters is archived upstream; LangChain now ships the same client as langchain[mcp].',
  },
  {
    name: 'CrewAI',
    lang: 'python',
    code: `from crewai_tools import MCPServerAdapter

with MCPServerAdapter({"url": "${MCP}", "transport": "streamable-http"}) as tools:
    buyer = Agent(role="API buyer", tools=tools, ...)`,
    note: 'Without a key you get the public tools, such as the API marketplace.',
  },
];

function Code({ children }: { children: string }) {
  return (
    <pre className="panel overflow-x-auto p-5 font-mono text-[13px] leading-relaxed">
      {children}
    </pre>
  );
}

export default function Developers() {
  return (
    <PublicPage
      label="Developers"
      title="Plug in with one link"
      intro="The skills marketplace and the spending limits are both remote MCP servers, so they work in Claude, Cursor, Codex and the main agent frameworks. There is a REST API for everything else."
    >
      <section className="grid items-start gap-6 lg:grid-cols-[1fr_1.3fr]">
        <div>
          <h2 className="text-[30px] leading-tight">Use skills</h2>
          <p className="mt-3 max-w-[48ch] text-[var(--l-dim)]">
            Add the connector and sign in when your app asks. The app can then find skills, read
            their scores and run them, inside the daily limit you give it.
          </p>
          <Link href="/go/connect" className="btn btn-solid mt-6">
            Connect an app
          </Link>
        </div>
        <Code>{`# Claude: Settings → Connectors → Add custom connector
${CONNECTOR_URL}

# Claude Code
claude mcp add --transport http privex-skills \\
  ${CONNECTOR_URL}`}</Code>
      </section>

      <section className="mt-16 grid items-start gap-6 lg:grid-cols-[1fr_1.3fr]">
        <div>
          <h2 className="text-[30px] leading-tight">Sell a skill from your own server</h2>
          <p className="mt-3 max-w-[48ch] text-[var(--l-dim)]">
            We send your endpoint a signed request and return its answer to the buyer. Your method
            stays private. You have 30 seconds to answer.
          </p>
          <Link href="/go/skills" className="btn btn-line mt-6">
            Open the seller console
          </Link>
        </div>
        <Code>{`POST https://api.example.com/skills/invoice
Privex-Skill-Signature: t=<unix>,v1=<hmac-sha256>

{ "skill": "invoice-to-json", "version": 3,
  "runId": "…", "test": false, "input": "…" }

// v1 = HMAC-SHA256(secret, t + "." + body)
// answer with
{ "output": "{ \\"total\\": \\"1240.00\\" }" }`}</Code>
      </section>

      <h2 className="mt-20 text-[30px] leading-tight">Spending limits in your framework</h2>
      <p className="mt-3 max-w-[64ch] text-[var(--l-dim)]">
        Server: <span className="font-mono text-[var(--l-text)]">{MCP}</span>. With an agent key
        from your desk, the tools budget, pay, vaults_list and vault_status check every payment
        against the limits you sealed, before anything is signed.
      </p>
      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        {SNIPPETS.map((s) => (
          <div key={s.name}>
            <p className="mb-2.5 text-lg">{s.name}</p>
            <Code>{s.code}</Code>
            {s.note ? <p className="mt-2 text-sm text-[var(--l-dim)]">{s.note}</p> : null}
          </div>
        ))}
      </div>

      <h2 className="mt-20 text-[30px] leading-tight">REST API</h2>
      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <div>
          <p className="mb-2.5 text-lg">Public, no key</p>
          <Code>{`curl "${API_URL}/v1/skills?q=invoice"
curl ${API_URL}/v1/skills/SLUG
curl ${API_URL}/v1/public/services
curl ${API_URL}/v1/public/agents
curl ${API_URL}/v1/public/stats`}</Code>
        </div>
        <div>
          <p className="mb-2.5 text-lg">Run a skill with an agent key</p>
          <Code>{`curl -X POST ${API_URL}/v1/agent/skills/SLUG/run \\
  -H "Authorization: Bearer ap_ak_…" \\
  -H "Content-Type: application/json" \\
  -d '{"input": "…"}'`}</Code>
        </div>
      </div>
    </PublicPage>
  );
}
