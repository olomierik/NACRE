import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicPage } from '@/components/public-page';

export const metadata: Metadata = { title: 'Developers' };

const MCP = 'https://api.ericacfo.com/mcp';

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
    code: `claude mcp add --transport http aetherpay ${MCP} \\
  --header "Authorization: Bearer ap_ak_…"`,
  },
  {
    name: 'OpenAI Agents SDK (Python)',
    lang: 'python',
    code: `from agents import Agent, Runner
from agents.mcp import MCPServerStreamableHttp

async with MCPServerStreamableHttp(
    name="aetherpay",
    params={"url": "${MCP}",
            "headers": {"Authorization": f"Bearer {AETHERPAY_AGENT_KEY}"}},
) as aetherpay:
    agent = Agent(name="Trader", instructions="Trade only inside the vault rules.",
                  mcp_servers=[aetherpay])
    result = await Runner.run(agent, "Backtest NVDA, then check my trading vault.")`,
  },
  {
    name: 'OpenAI Agents SDK (TypeScript)',
    lang: 'ts',
    code: `import { Agent, run, MCPServerStreamableHttp } from '@openai/agents';

const aetherpay = new MCPServerStreamableHttp({ url: '${MCP}', name: 'aetherpay' });
await aetherpay.connect();
const agent = new Agent({ name: 'Trader', mcpServers: [aetherpay] });
const result = await run(agent, 'Show live prices for TSLA and ETH.');
await aetherpay.close();`,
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
    "aetherpay": {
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
    analyst = Agent(role="Market analyst", tools=tools, ...)`,
    note: 'Public tools (prices, backtests, x402 services) without a key.',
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
      title="Give your agent a budget it cannot break"
      intro={
        <>
          One remote MCP server works with every major agent framework. Without a key it offers live
          prices, backtests and the API marketplace. With an agent key from your desk it adds the
          vault tools: budgets, order previews and orders, all checked against sealed rules on our
          server before anything is signed.
        </>
      }
    >
      <section className="grid gap-4 md:grid-cols-3">
        {[
          [
            '1. Try it free',
            'Paper vaults trade at live Chainlink prices with no money at all. x402 payments default to Base Sepolia test USDC.',
          ],
          [
            '2. Seal limits',
            'In your desk: create an agent, a vault, and seal its limits for a set time. Copy the agent key.',
          ],
          [
            '3. Connect',
            'Add the MCP server below, or call the REST API. LIVE swaps come back as transactions for the agent’s own wallet.',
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
        live_prices, backtest, x402_services; with a key also budget, vaults_list, vault_status,
        markets_list, market_quote, order_preview, order_place, order_confirm, orders_pending.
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
          <Code>{`curl https://api.ericacfo.com/v1/public/board
curl "https://api.ericacfo.com/v1/public/backtest?symbol=BTC"
curl https://api.ericacfo.com/v1/public/services
curl https://api.ericacfo.com/v1/public/agents
curl https://api.ericacfo.com/v1/public/stats`}</Code>
        </div>
        <div>
          <p className="mb-2 font-medium">Agent key</p>
          <Code>{`curl -H "Authorization: Bearer ap_ak_…" \\
  https://api.ericacfo.com/v1/agent/vaults

curl -X POST -H "Authorization: Bearer ap_ak_…" \\
  -H "content-type: application/json" \\
  -d '{"side":"buy","symbol":"ETH","amountUsd":"25"}' \\
  https://api.ericacfo.com/v1/agent/vaults/VAULT_ID/orders/preview`}</Code>
        </div>
      </div>

      <div className="panel mt-12 flex flex-wrap items-center justify-between gap-4 p-6">
        <div>
          <p className="font-medium">Selling an API?</p>
          <p className="text-sm text-[var(--l-dim)]">
            Publish a <span className="font-mono">/.well-known/x402</span> manifest and list it in
            the marketplace, where agents with budgets look for services.
          </p>
        </div>
        <Link
          href="/go/listings"
          className="rounded-lg bg-[var(--l-cyan)] px-4 py-2 text-sm font-semibold text-[#04060c] hover:bg-white"
        >
          List your API
        </Link>
      </div>
    </PublicPage>
  );
}
