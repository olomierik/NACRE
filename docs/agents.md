# Buying: the agent SDK

`@aetherpay/agent` lets an agent pay for x402 resources with one call, inside the limits
you set.

```ts
import { createAgent, PolicyDeniedError } from '@aetherpay/agent';
import { privateKeyToAccount } from 'viem/accounts';

const agent = createAgent({
  evm: privateKeyToAccount(process.env.AGENT_PRIVATE_KEY as `0x${string}`),
  apiKey: process.env.AETHERPAY_AGENT_KEY, // ap_ak_…
  apiUrl: process.env.AETHERPAY_API_URL,
  policy: { limits: { perRequest: '0.25', daily: '5' } },
  preferredNetworks: ['eip155:8453', 'eip155:*'],
});

const { response, payment } = await agent.pay('https://api.example.com/forecast?city=Accra');
```

`pay(input, init)` takes the same arguments as `fetch`. When the resource is free, it
returns the response with `payment: null`. When the resource asks for payment:

1. **Choose an option.** It reads the `PAYMENT-REQUIRED` options and keeps the ones it has
   a signer for, ordered by `preferredNetworks`.
2. **Check locally.** It applies the hard cap (`maxPerRequestUsd`, default `"1"`) and the
   local `policy`. These cost nothing and need no network.
3. **Authorize on the server.** With an `apiKey`, it calls `POST /v1/agent/authorize` with
   the URL, network, asset, amount and `payTo`. Privex Labs checks that the agent is active,
   that its budgets are not exceeded, and every project and agent policy. Authorizations
   are serialized per project (a row lock), so two parallel calls cannot both spend the
   last dollar of a budget.
4. **Sign locally.** It signs with the `@x402/evm` (or `@x402/svm`) client and retries the
   request with `PAYMENT-SIGNATURE`.
5. **Report.** It sends the outcome (settled, failed or canceled; transaction hash; HTTP
   status; latency) to `POST /v1/agent/payments/:id/complete`. If the authorization is
   never used, it expires after `AUTHORIZATION_TTL_SECONDS`.

The private key is only used in step 4, in your process. Privex Labs never receives it and
has no way to sign for the agent.

## Options

| Option                | Default             |                                                                                                                             |
| --------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `evm`                 | none                | EVM signer. A viem `LocalAccount` works as-is.                                                                              |
| `schemes`             | `[]`                | More x402 scheme clients, e.g. `{ network: 'solana:*', client: new ExactSvmScheme(signer) }`.                               |
| `apiKey`              | none                | Agent key. Turns on server-side budgets, policies, the pause switch and the dashboard feed.                                 |
| `apiUrl`              | `AETHERPAY_API_URL` |                                                                                                                             |
| `serverAuthorization` | `'required'`        | If the API cannot be reached: `'required'` refuses to pay (fails closed); `'best-effort'` pays under the local policy only. |
| `policy`              | none                | Local policy, in the same format as the [server policies](policies.md).                                                     |
| `maxPerRequestUsd`    | `'1'`               | Hard cap per payment, separate from any policy. Setting it to `false` removes the cap.                                      |
| `preferredNetworks`   | server order        | CAIP-2 ids or wildcards.                                                                                                    |
| `onPayment`           | none                | Called after each payment attempt that reached signing: `{ status, url, receipt, error? }`.                                 |
| `logger`              | silent              | The SDK never logs keys or signatures.                                                                                      |

## Receipts

`payment` is a `PaymentReceipt`:

```ts
{
  network: 'eip155:84532', asset: '0x036C…', amount: '10000', amountUsd: '0.01',
  payTo: '0x…', payer: '0x…', transaction: '0xabc…',
  explorerUrl: 'https://sepolia.basescan.org/tx/0xabc…', authorizationId: 'cm…',
}
```

## Errors

Every SDK error extends `AetherPayError` and has a stable `code`.

```ts
try {
  await agent.pay(url);
} catch (err) {
  if (err instanceof PolicyDeniedError) {
    // err.source: 'local' | 'server'; err.code e.g. 'DAILY_LIMIT'
  }
}
```

| Code                                                                                               | Meaning                                                                                                                     |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `PER_REQUEST_LIMIT`, `HOURLY_LIMIT`, `DAILY_LIMIT`, `WEEKLY_LIMIT`, `MONTHLY_LIMIT`, `TOTAL_LIMIT` | A spending limit would be exceeded.                                                                                         |
| `RATE_LIMIT`                                                                                       | Too many payments in the policy's window.                                                                                   |
| `DOMAIN_NOT_ALLOWED` / `DOMAIN_DENIED`                                                             | The URL's host is not on the allow list, or is on the deny list.                                                            |
| `NETWORK_*`, `ASSET_*`, `PAYTO_*`                                                                  | Same, for network, asset and recipient.                                                                                     |
| `OUTSIDE_SCHEDULE`                                                                                 | Outside the policy's allowed days or hours.                                                                                 |
| `MAINNET_NOT_ALLOWED`                                                                              | `testnetOnly` is set.                                                                                                       |
| `NOT_BONDED`                                                                                       | `requireBond` is set and no active Bonded API Guarantee covers this URL and method.                                         |
| `BOND_TOO_SMALL`                                                                                   | The endpoint's bond is under `requireBond.minBondUsd`.                                                                      |
| `UPTIME_TOO_LOW`                                                                                   | 30-day uptime is under `requireBond.minUptimePct`, or there is no record yet.                                               |
| `ASSET_NOT_VALUED`                                                                                 | The asset has no USD value (only USDC is valued), so USD limits can't be checked.                                           |
| `AGENT_PAUSED`                                                                                     | The agent was paused in the dashboard.                                                                                      |
| `API_UNREACHABLE`                                                                                  | Server authorization is required and the API could not be reached.                                                          |
| `NO_COMPATIBLE_PAYMENT_OPTION`                                                                     | No accepted network or scheme matches the agent's signers.                                                                  |
| `UNREPLAYABLE_BODY`                                                                                | The request body is a stream and cannot be sent twice. Pass a string, `Blob` or `ArrayBuffer`.                              |
| `PAYMENT_OUTCOME_UNKNOWN`                                                                          | The paid request failed in a way that leaves it unclear whether settlement happened. Check the transaction before retrying. |

## Checking the budget

```ts
const me = await agent.me();
// { agent: { name, status }, policies: [...], spentUsd: { daily: '1.20', ... }, remainingUsd: '3.80' }
```

## Using it as an LLM tool

Give a model a tool that calls `agent.pay`. The policy and budget still apply to every
call, however the model is prompted. See
[examples/claude-research-agent](../examples/claude-research-agent/README.md).
