# Privex Labs

Bonded API Guarantees and payment middleware for AI agents, built on the open
[x402](https://x402.org) protocol.

x402 payments are final, so a paid call that fails is money lost. With **Bonded API
Guarantees** a provider backs its endpoint with a USDC bond on Base; monitors and signed
receipts measure every hourly epoch, and when the promise breaks, buyers are paid a multiple
of what they spent, straight from the bond. Agents check the bond before paying, and spend
inside **sealed limits**: limits cap what an agent spends, bonds refund bad calls.
See [Bonded API Guarantees](docs/guarantees.md).

- **Sellers** add one middleware to an Express, Hono, Next.js or FastAPI app. Unpaid
  requests get an HTTP 402 with the price, asset and network. Paid requests are verified
  and settled in USDC.
- **Agents** call `agent.pay(url)`. The SDK handles the whole 402 → policy check → sign →
  retry flow, and the private key never leaves the agent's process.
- **Providers** register a guarantee and post a bond from their desk, and add
  `@bonded/x402-seller` so every paid call carries a signed receipt.
- **Buyers** wrap their x402 fetch with `@bonded/x402-client` (or use the MCP tools) to check
  bonds, countersign receipts and claim payouts.
- **Skills marketplace:** sellers list AI skills; the platform tests each one (with hidden
  tests) and shows buyers the score. Connect Claude once with one link and use every skill,
  or use them from the browser extension. See [Skills marketplace](docs/skills.md).
- **The dashboard** is where you manage projects, API keys, agents, sealed vaults, policies,
  guarantees, webhooks and facilitators, and watch payments arrive live. Public pages show
  every bonded API's reliability and any wallet's payouts.

```ts
// Seller: charge $0.01 per call
const aether = createAetherPay({ payTo: '0xYourAddress', networks: ['base'] });
app.use(aetherpayExpress(aether, { 'GET /forecast': { price: '$0.01' } }));

// Agent: pay for it, inside budget
const agent = createAgent({ evm: privateKeyToAccount(key), apiKey: 'ap_ak_…' });
const { response, payment } = await agent.pay('https://api.example.com/forecast');
```

## What's different

|                                   |                                                                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Smart Facilitator Router**      | Each payment goes to the facilitator with the best live score for fee, success rate and latency. A circuit breaker skips facilitators that are failing, and a payment's settle goes to the same facilitator that verified it.              |
| **Natural-language policies**     | Write "max $5 a day, only api.weather.dev, no mainnet on weekends" and get validated, enforceable JSON rules. Works with Anthropic, OpenAI, Grok (xAI), any OpenAI-compatible local model (Ollama, vLLM, LM Studio), or an offline parser. |
| **Limits enforced on the server** | The agent SDK checks policy locally, and the Privex Labs API checks again, authoritatively, _before_ the agent signs. A paused agent, or one over its budget, cannot get an authorization.                                                 |
| **Multi-chain via CAIP-2**        | Base, Arbitrum, Polygon and Solana, mainnet and testnet, all addressed as CAIP-2 ids (`eip155:8453`, `solana:5eykt4…`).                                                                                                                    |
| **Bonded guarantees**             | Five UUPS contracts on Base (registry, bond vault, monitor staking, settlement, dispute court). Payout = min(k × spend, cap × share, 20% of cap), 24 h challenge window, 72 h arbitration, 90-day Merkle claims.                           |
| **Webhooks**                      | Signed `payment.*` and `agent.*` events, retried with backoff. Every delivery is visible in the dashboard and can be resent from there.                                                                                                    |

## Repository layout

```
apps/
  api/                 Hono API: agent authorization, seller events, hosted facilitator, webhooks,
                       guarantees (receipts, monitor probes, epoch settlement worker), MCP
  dashboard/           Next.js 15 dashboard (Auth.js, Tailwind, Prisma)
  monitor/             Guarantee monitor: signed health and paid probes, root signing
  extension/           Privex Skills browser extension (Chrome side panel)
packages/
  core/                CAIP-2 chains, USD money, policy schema + engine, webhook signing, API schemas
  router/              Smart Facilitator Router (an x402 FacilitatorClient)
  server/              Seller middleware: Express, Hono, fetch/Next.js
  agent/               Agent SDK: pay(), budgets and policies, server authorization
  policy-compiler/     English → policy rules, LLM-agnostic
  db/                  Prisma schema, migrations, seed, guarantee settlement
  contracts/           Guarantee contracts (Solidity, Hardhat tests, deploy script, ABIs)
  x402-seller/         @bonded/x402-seller: receipts and health endpoint for providers
  x402-client/         @bonded/x402-client: guarantee lookup, countersigned receipts for buyers
  mcp/                 MCP servers: guarantees, payouts, budgets; the skills connector
python/
  aetherpay-fastapi/   FastAPI middleware (wraps the official x402 Python SDK)
examples/              Express, Hono, Next.js and FastAPI sellers; a basic agent; a Claude research agent
docs/                  Developer documentation
```

## Quick start (local)

Requirements: Node 22.19+, pnpm 10, PostgreSQL 16 (Python 3.11+ for the FastAPI package).

```bash
pnpm install
```

```bash
cp apps/api/.env.example apps/api/.env && cp apps/dashboard/.env.example apps/dashboard/.env
```

Fill in `DATABASE_URL`, `AETHERPAY_ENCRYPTION_KEY` and `AUTH_SECRET` (each `.env.example`
says how to generate them). Then:

```bash
pnpm build && pnpm db:deploy && pnpm db:seed
```

```bash
pnpm dev
```

The dashboard runs on http://localhost:3000 and the API on http://localhost:4000. The seed
prints a demo login and one-time API keys. Its payments are synthetic.

Next: [Getting started](docs/getting-started.md), which takes you from zero to a paid
request on Base Sepolia.

## Documentation

- [Getting started](docs/getting-started.md)
- [Bonded API Guarantees](docs/guarantees.md)
- [Skills marketplace, Claude connector and browser extension](docs/skills.md)
- [Vaults: sealed spending limits](docs/vaults.md)
- [Selling: server middleware](docs/sellers.md) (Express, Hono, Next.js, FastAPI)
- [Buying: the agent SDK](docs/agents.md)
- [Policies and the natural-language compiler](docs/policies.md)
- [Smart Facilitator Router](docs/router.md)
- [Networks (CAIP-2)](docs/networks.md)
- [Webhooks](docs/webhooks.md)
- [API reference](docs/api.md)
- [Security model](docs/security.md)
- [Deploying](docs/deploy.md)

## Development

```bash
pnpm typecheck && pnpm lint && pnpm test
```

API and database tests need `TEST_DATABASE_URL` pointing at a disposable database
with migrations applied (`DATABASE_URL=$TEST_DATABASE_URL pnpm db:deploy`).

## License

Apache-2.0
