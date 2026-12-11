/**
 * A Claude agent that buys data from paid APIs to answer a question, within a budget.
 *
 * Claude decides which paid endpoint to call; every call goes through agent.pay(), so the
 * AetherPay policy (per-request cap, daily budget, allowed domains, pause switch) is
 * enforced server-side before anything is signed. A refused payment comes back to Claude
 * as a tool error and it continues with what it has.
 *
 * The agent loop runs in this process on purpose: the paid tool signs with a wallet key
 * that must stay on your infrastructure.
 *
 *   ANTHROPIC_API_KEY=... AGENT_PRIVATE_KEY=0x... AETHERPAY_AGENT_KEY=ap_ak_... \
 *     pnpm start "Should I bring an umbrella to Accra this week?"
 *
 * Start the express-seller example first (it serves the paid /forecast endpoint).
 */
import { createAgent, PolicyDeniedError } from '@aetherpay/agent';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';

const key = process.env.AGENT_PRIVATE_KEY;
if (!key?.startsWith('0x')) throw new Error('Set AGENT_PRIVATE_KEY (0x-prefixed, testnet wallet)');

const CATALOG = process.env.CATALOG_URL ?? 'http://localhost:3001';
const question = process.argv[2] ?? 'Should I bring an umbrella to Accra this week?';

const wallet = createAgent({
  evm: privateKeyToAccount(key as `0x${string}`),
  ...(process.env.AETHERPAY_AGENT_KEY ? { apiKey: process.env.AETHERPAY_AGENT_KEY } : {}),
  policy: { limits: { perRequest: '0.10', daily: '1' }, testnetOnly: true },
});

let spentMicros = 0n;

const buyData = betaZodTool({
  name: 'buy_data',
  description:
    `Fetch a paid HTTP resource from the data catalog at ${CATALOG}. Each call costs real ` +
    'money (USDC). Available: GET /forecast?city=<name> ($0.01, three-day weather forecast). ' +
    'Only call what you need to answer; payments may be refused by the spending policy.',
  inputSchema: z.object({
    path: z
      .string()
      .regex(/^\/[\w\-/?=&%.]*$/)
      .describe('Path and query, e.g. /forecast?city=Accra'),
  }),
  run: async ({ path }) => {
    try {
      const { response, payment } = await wallet.pay(new URL(path, CATALOG));
      if (payment?.amountUsd) spentMicros += BigInt(Math.round(Number(payment.amountUsd) * 1e6));
      const body = await response.text();
      return JSON.stringify({
        status: response.status,
        paidUsd: payment?.amountUsd ?? '0',
        body: body.slice(0, 4000),
      });
    } catch (err) {
      if (err instanceof PolicyDeniedError) {
        return JSON.stringify({ error: 'payment_refused', reason: err.message });
      }
      return JSON.stringify({
        error: 'request_failed',
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  },
});

const client = new Anthropic();
const final = await client.beta.messages.toolRunner({
  model: 'claude-opus-5-5',
  max_tokens: 16000,
  max_iterations: 8,
  output_config: { effort: 'medium' },
  // If a request is declined by a safety classifier, retry it server-side on a fallback model.
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  system:
    'You are a research assistant with a small budget for paid data APIs. Buy only the data ' +
    'you need, then answer concisely and say what you paid for.',
  tools: [buyData],
  messages: [{ role: 'user', content: question }],
});

if (final.stop_reason === 'refusal') {
  console.error('The model declined this request.');
  process.exitCode = 1;
} else {
  for (const block of final.content) if (block.type === 'text') console.log(block.text);
}
console.log(`\nSpent on data: $${(Number(spentMicros) / 1e6).toFixed(2)}`);
