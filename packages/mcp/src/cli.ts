#!/usr/bin/env node
/**
 * aetherpay-mcp: stdio MCP server.
 *
 *   AETHERPAY_AGENT_KEY=ap_ak_… npx aetherpay-mcp
 *
 * Claude Code:  claude mcp add aetherpay --env AETHERPAY_AGENT_KEY=ap_ak_… -- npx aetherpay-mcp
 * stdout carries the protocol; messages go to stderr. The key is never printed.
 *
 * Optional AETHERPAY_WALLET_KEY (0x… private key of the agent's own wallet) turns on the
 * `pay` tool. The key stays in this process: it signs x402 payments locally after the
 * AetherPay API has approved each one, and is never sent anywhere or printed.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createAgent } from '@aetherpay/agent';
import { privateKeyToAccount } from 'viem/accounts';
import { createServer, DEFAULT_API_URL, type Payer } from './index.js';

const apiKey = process.env.AETHERPAY_AGENT_KEY ?? '';
if (!apiKey) {
  process.stderr.write(
    'aetherpay-mcp: no AETHERPAY_AGENT_KEY, so only the public tools (prices, backtests, x402 services) are on\n',
  );
}
const baseUrl = process.env.AETHERPAY_API_URL ?? DEFAULT_API_URL;
if (!/^https:\/\//.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(baseUrl)) {
  process.stderr.write('aetherpay-mcp: AETHERPAY_API_URL must use https\n');
  process.exit(1);
}

const walletKey = process.env.AETHERPAY_WALLET_KEY ?? '';
let payer: Payer | undefined;
if (walletKey && apiKey) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(walletKey)) {
    process.stderr.write(
      'aetherpay-mcp: AETHERPAY_WALLET_KEY must be a 0x-prefixed 32-byte hex key\n',
    );
    process.exit(1);
  }
  const account = privateKeyToAccount(walletKey as `0x${string}`);
  // Fail closed: no payment is signed unless the AetherPay API approves it.
  payer = createAgent({ evm: account, apiKey, apiUrl: baseUrl, serverAuthorization: 'required' });
  process.stderr.write(`aetherpay-mcp: pay tool on, wallet ${account.address}\n`);
}

const server = createServer({ baseUrl, apiKey }, payer);
await server.connect(new StdioServerTransport());
process.stderr.write(`aetherpay-mcp: connected to ${baseUrl}\n`);
