/**
 * The smallest paying agent: one call to agent.pay() handles 402 → policy check → sign → retry.
 *
 *   AGENT_PRIVATE_KEY=0x... AETHERPAY_AGENT_KEY=ap_ak_... pnpm start http://localhost:3001/forecast?city=Accra
 *
 * The private key never leaves this process. AetherPay only sees the payment intent
 * (URL, amount, network) and authorizes it against the agent's budget server-side.
 * Use a testnet wallet funded with Base Sepolia USDC (https://faucet.circle.com).
 */
import { createAgent, PolicyDeniedError } from '@aetherpay/agent';
import { privateKeyToAccount } from 'viem/accounts';

const key = process.env.AGENT_PRIVATE_KEY;
if (!key?.startsWith('0x')) throw new Error('Set AGENT_PRIVATE_KEY (0x-prefixed, testnet wallet)');
const url = process.argv[2] ?? 'http://localhost:3001/forecast?city=Accra';

const agent = createAgent({
  evm: privateKeyToAccount(key as `0x${string}`),
  ...(process.env.AETHERPAY_AGENT_KEY ? { apiKey: process.env.AETHERPAY_AGENT_KEY } : {}),
  // Local guardrails, checked before the API is even contacted.
  policy: { limits: { perRequest: '0.25', daily: '2' }, testnetOnly: true },
  preferredNetworks: ['eip155:84532'],
  onPayment: (e) => {
    console.log(`[payment] ${e.status} ${e.receipt.amountUsd ?? '?'} USD on ${e.receipt.network}`);
  },
});

try {
  const { response, payment } = await agent.pay(url);
  console.log(`HTTP ${String(response.status)}`, await response.json());
  if (payment) {
    console.log(`Paid $${payment.amountUsd ?? '?'} → ${payment.payTo}`);
    if (payment.explorerUrl) console.log(`Transaction: ${payment.explorerUrl}`);
  } else {
    console.log('The resource was free.');
  }
} catch (err) {
  if (err instanceof PolicyDeniedError) {
    console.error(`Refused by ${err.source} policy (${err.code}): ${err.message}`);
    process.exitCode = 2;
  } else {
    throw err;
  }
}
