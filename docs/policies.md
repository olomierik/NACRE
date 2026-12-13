# Policies and the natural-language compiler

A policy is a small JSON rule set. The same pure engine (`evaluatePolicies` in
`@aetherpay/core`) enforces it in three places:

- **Agent SDK.** A fast local check before anything leaves the process.
- **Privex Labs API.** The authoritative check, run before an agent is allowed to sign.
- **Dashboard.** Previews what a compiled policy would allow.

Policies attach to a **project** (they apply to every agent in it) or to a single
**agent**. A payment must pass _every_ policy that applies, so the tightest limit wins.

## Rules

```jsonc
{
  "version": 1,
  "limits": {
    // USD decimal strings, up to 6 decimals
    "perRequest": "0.50",
    "hourly": "2",
    "daily": "10",
    "weekly": "50",
    "monthly": "150",
    "total": "500", // lifetime budget
  },
  "rateLimit": { "maxRequests": 100, "windowSeconds": 3600 },
  "allow": {
    // if a list is present, the payment must match it
    "domains": ["api.weather.dev", "*.example.com"],
    "networks": ["eip155:8453", "eip155:*"],
    "assets": ["USDC"],
    "payTo": ["0x…"],
  },
  "deny": { "domains": ["*.casino.example"] }, // deny always wins
  "schedule": {
    "timezone": "Africa/Lagos",
    "days": [1, 2, 3, 4, 5],
    "hours": { "start": 8, "end": 20 },
  },
  "testnetOnly": true,
  // only pay endpoints covered by a Bonded API Guarantee (both fields optional)
  "requireBond": { "minBondUsd": "5000", "minUptimePct": 99.5 },
}
```

Things to know about how rules are applied:

- Periods are **rolling**: `daily` means the last 24 hours, not since midnight. Spend
  counts settled payments plus authorizations that are still pending, so an agent can't
  get around a limit by running payments in parallel.
- `*.example.com` matches subdomains only. Add `example.com` as well to include the apex
  domain.
- `"USDC"` in `assets` is resolved to the right USDC contract or mint on each network.
- An empty list (`"domains": []`) allows nothing.
- `requireBond` only allows endpoints covered by an active, registered
  [Bonded API Guarantee](guarantees.md) whose bond is at or above its floor. The guarantee
  is found by URL (exact, then without the query string) and HTTP method. `minBondUsd`
  sets a higher bond, and `minUptimePct` (90–100) a measured uptime over the last 30 days;
  an API with no measured record yet fails `minUptimePct`. Deny codes: `NOT_BONDED`,
  `BOND_TOO_SMALL`, `UPTIME_TOO_LOW`. The API looks the bond up on every authorization;
  the agent SDK's local pre-check cannot, so it skips this rule and leaves it to the API.
  In plain English: "only pay bonded APIs with a $5,000 bond and 99.5% uptime".
- Policies are parsed with the strict schema in `@aetherpay/core`. A stored policy that no
  longer parses blocks payments instead of being ignored.

## The natural-language compiler

Write the policy in English in the dashboard's **Policies** page:

> Agents can spend at most $2 per request and $20 per week. Only pay *.openweather.example
> and api.news.example, never on mainnet, and only on weekdays during Lagos business hours.

The compiler sends this to an LLM, which proposes rules. Then `@aetherpay/policy-compiler`
decides what is accepted:

1. The output is normalized and validated against the real policy schema. If it is
   invalid, the errors are sent back to the model once to fix.
2. **Domains and addresses that are not in your text are removed**, with a warning. The
   model cannot add a recipient you never wrote.
3. You get the rules, a plain-English description of each one, warnings, and anything
   that couldn't be expressed as a rule (for example, "only buy weather data that is
   less than an hour old").
4. Nothing is applied until you review the rules and click **Save**.

The text is sent inside a `<policy>` tag and treated as data, so instructions written into
the policy text can only change what the model _proposes_. They can't skip validation or
the review step.

### Providers

The compiler is LLM-agnostic. Choose a provider with environment variables on the
dashboard:

| `POLICY_LLM_PROVIDER` | Needs                                              | Notes                                                                                                                                                              |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `anthropic`           | `ANTHROPIC_API_KEY`                                | Official Anthropic SDK with structured outputs. Default model `claude-opus-5-5`; change it with `POLICY_LLM_MODEL`. Server-side refusal fallback is on by default. |
| `openai`              | `OPENAI_API_KEY`, `POLICY_LLM_MODEL`               | Strict JSON-schema output.                                                                                                                                         |
| `xai` (alias `grok`)  | `XAI_API_KEY`, `POLICY_LLM_MODEL`                  | xAI's OpenAI-compatible API.                                                                                                                                       |
| `local`               | `POLICY_LLM_MODEL`, optional `POLICY_LLM_BASE_URL` | Any OpenAI-compatible server: Ollama (default `http://localhost:11434/v1`), vLLM, LM Studio, llama.cpp.                                                            |
| `heuristic`           | nothing                                            | Offline pattern parser. Handles common limit, domain, network and schedule phrases. Used when no provider is configured.                                           |

If `POLICY_LLM_PROVIDER` is not set, the dashboard uses Anthropic when
`ANTHROPIC_API_KEY` is set, and the heuristic parser otherwise.

### In code

```ts
import { compilePolicy, providerFromEnv, AnthropicProvider } from '@aetherpay/policy-compiler';

const result = await compilePolicy('max $5 a day, testnet only', { provider: providerFromEnv() });
// result.policy, result.explanation, result.warnings, result.unsupported

// Or construct a provider yourself:
new AnthropicProvider({ model: 'claude-opus-5-5', effort: 'low', fallback: true });
```

To add a provider, implement `LLMProvider` (`generateJson(request)`, returning the parsed JSON).
That is one method.
