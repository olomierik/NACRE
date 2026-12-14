import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Developers' };

const MCP = 'https://api.privex.world/mcp';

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
    agent = Agent(name="Buyer", instructions="Only pay bonded APIs, inside the vault rules.",
                  mcp_servers=[privex])
    result = await Runner.run(agent, "Is the forecast API bonded? Then check my payouts.")`,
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
    note: 'Public tools (guarantees, reliability, payouts, x402 services) without a key.',
  },
];

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-[var(--l-line)] bg-black/40 p-4 font-mono text-xs leading-relaxed">
      {children}
    </pre>
  );
}

export default function Developers() {
  return (
    <PublicPage
      label="Developers"
      title="Pay APIs that pay you back"
      intro={
        <>
          One remote MCP server works with every major agent framework. Without a key it looks up
          bonded guarantees, reliability scores and payouts, and lists the API marketplace. With an
          agent key from your desk it adds the budget tools: sealed spending limits checked on our
          server before any payment is signed. Limits cap what an agent spends; bonds refund bad
          calls.
        </>
      }
    >
      <section className="grid gap-4 md:grid-cols-3">
        {[
          [
            '1. Check the bond',
            'Before paying, ask guarantee_lookup or GET /v1/guarantees?url= whether the endpoint is bonded and how it did over 30 days.',
          ],
          [
            '2. Send receipts',
            'Wrap your x402 fetch with @bonded/x402-client: every paid call gets a receipt signed by you and the seller.',
          ],
          [
            '3. Get paid back',
            'When an epoch breaks its promise you are owed k × your spend. Claim with claim_payout or on the payouts page.',
          ],
        ].map(([t, b]) => (
          <div key={t} className="panel p-5">
            <p className="font-medium">{t}</p>
            <p className="mt-2 text-sm text-[var(--l-dim)]">{b}</p>
          </div>
        ))}
      </section>

      <h2 className="mt-12 text-2xl font-semibold">Connect a framework</h2>
      <p className="mt-2 text-sm text-[var(--l-dim)]">
        Server: <span className="font-mono">{MCP}</span> (Streamable HTTP, stateless). Tools:
        guarantee_lookup, reliability_score, claim_status, claim_payout, x402_services; with a key
        also budget, pay, vaults_list, vault_status.
      </p>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {SNIPPETS.map((s) => (
          <div key={s.name}>
            <p className="mb-2 font-medium">{s.name}</p>
            <Code>{s.code}</Code>
            {s.note ? <p className="mt-2 text-xs text-[var(--l-dim)]">{s.note}</p> : null}
          </div>
        ))}
      </div>

      <h2 className="mt-12 text-2xl font-semibold">REST API</h2>
      <div className="mt-4 grid gap-6 lg:grid-cols-2">
        <div>
          <p className="mb-2 font-medium">Public, no key</p>
          <Code>{`curl "https://api.privex.world/v1/guarantees?url=https://api.example.com/v1/x"
curl "https://api.privex.world/v1/guarantees/ID/reliability?range=30d"
curl https://api.privex.world/v1/payouts/0xYOUR_WALLET
curl https://api.privex.world/v1/public/services
curl https://api.privex.world/v1/public/agents
curl https://api.privex.world/v1/public/stats`}</Code>
        </div>
        <div>
          <p className="mb-2 font-medium">Buyer SDK</p>
          <Code>{`import { createBondedClient } from '@bonded/x402-client';

// paidFetch: your x402 fetch (e.g. wrapFetchWithPayment)
const bonded = createBondedClient({ account, fetch: paidFetch });
const g = await bonded.checkGuarantee('https://api.example.com/v1/x');
if (g?.bonded) await bonded.fetch('https://api.example.com/v1/x');
await bonded.flush(); // receipts go out in batches`}</Code>
        </div>
      </div>

      <div className="panel mt-12 flex flex-wrap items-center justify-between gap-4 p-6">
        <div>
          <p className="font-medium">Selling an API?</p>
          <p className="text-sm text-[var(--l-dim)]">
            Post a USDC bond behind your promise and add{' '}
            <span className="font-mono">@bonded/x402-seller</span> to sign receipts. Bonded APIs
            show the badge in the marketplace, the MCP tools and the x402 manifest.
          </p>
        </div>
        <Link
          href="/go/guarantees"
          className="rounded-lg bg-[var(--l-cyan)] px-4 py-2 text-sm font-semibold text-[#04060c] hover:bg-white"
        >
          Bond your API
        </Link>
      </div>
    </PublicPage>
  );
}
