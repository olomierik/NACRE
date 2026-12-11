# Claude research agent

A Claude agent that buys data from paid APIs to answer a question, within a budget.

Claude gets one tool, `buy_data`, which calls `agent.pay()`. Every purchase goes through
AetherPay's policy check before anything is signed. A refused payment (over budget,
domain not allowed, agent paused) comes back to Claude as a tool error, and Claude
carries on with what it has.

```bash
ANTHROPIC_API_KEY=… AGENT_PRIVATE_KEY=0x… AETHERPAY_AGENT_KEY=ap_ak_… AETHERPAY_API_URL=http://localhost:4000 pnpm start "Should I bring an umbrella to Accra this week?"
```

Start [express-seller](../express-seller/README.md) first. `CATALOG_URL` points at it
(default `http://localhost:3001`).

Implementation notes:

- It uses the official Anthropic TypeScript SDK's tool runner with a Zod-typed tool, model
  `claude-opus-5-5`, medium effort, and at most 8 iterations.
- **Server-side refusal fallback is on** (`fallbacks: 'default'` with the
  `server-side-fallback-2026-07-01` beta). If the model declines a request, the API re-runs
  it on a fallback model. The script also checks for `stop_reason === 'refusal'`.
- The agent loop runs in your process on purpose: the paid tool signs with a wallet key
  that must stay on your infrastructure.
