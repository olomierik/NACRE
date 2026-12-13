/**
 * Monitor process. Configuration (environment):
 *   MONITOR_PRIVATE_KEY  monitor signing key (secret; registered in the Monitor table and MonitorStaking)
 *   MONITOR_REGION       e.g. us-east, eu-west, ap-south (must match its registration)
 *   API_URL              guarantee API, default https://api.privex.world
 *   BONDED_CHAIN_ID      84532 (Base Sepolia, default) or 8453
 *   BONDED_SETTLEMENT    Settlement contract address
 *   PAYER_PRIVATE_KEY    optional wallet (secret) that pays for the 10-minute paid probes
 *   AETHERPAY_AGENT_KEY  optional agent key, so paid probes run under a Privex budget
 *   MAX_PROBE_USD        per-call cap for paid probes (default 0.05)
 */
import { createAgent } from '@aetherpay/agent';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import { Monitor } from './monitor.js';

const key = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const env = z
  .object({
    MONITOR_PRIVATE_KEY: key,
    MONITOR_REGION: z.string().min(1).max(40),
    API_URL: z.url().default('https://api.privex.world'),
    BONDED_CHAIN_ID: z.coerce.number().int().default(84532),
    BONDED_SETTLEMENT: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    PAYER_PRIVATE_KEY: key.optional(),
    AETHERPAY_AGENT_KEY: z.string().optional(),
    MAX_PROBE_USD: z.string().default('0.05'),
  })
  .parse(process.env);

const log = (msg: string, data?: unknown) => {
  process.stdout.write(`${JSON.stringify({ t: new Date().toISOString(), msg, data })}\n`);
};

const payer = env.PAYER_PRIVATE_KEY
  ? createAgent({
      evm: privateKeyToAccount(env.PAYER_PRIVATE_KEY as Hex),
      ...(env.AETHERPAY_AGENT_KEY ? { apiKey: env.AETHERPAY_AGENT_KEY, apiUrl: env.API_URL } : {}),
      serverAuthorization: env.AETHERPAY_AGENT_KEY ? 'required' : 'best-effort',
      maxPerRequestUsd: env.MAX_PROBE_USD,
    })
  : null;

const monitor = new Monitor({
  account: privateKeyToAccount(env.MONITOR_PRIVATE_KEY as Hex),
  region: env.MONITOR_REGION,
  apiUrl: env.API_URL,
  chainId: env.BONDED_CHAIN_ID,
  settlement: env.BONDED_SETTLEMENT as Hex,
  paidFetch: payer ? (input, init) => payer.fetch(input, init) : null,
  log,
});

let stopping = false;
async function loop(): Promise<void> {
  while (!stopping) {
    const now = Date.now();
    const minute = now - (now % 60_000);
    try {
      const r = await monitor.probeMinute(minute);
      log('probed', r);
      if ((minute / 60_000) % 5 === 0) log('roots', await monitor.signRoots());
    } catch (err) {
      log('monitor cycle failed', err instanceof Error ? err.message : String(err));
    }
    // Next minute, a few seconds in.
    const wait = minute + 60_000 + 3_000 - Date.now();
    await new Promise((r) => setTimeout(r, Math.max(1_000, wait)));
  }
}

log('monitor starting', { region: env.MONITOR_REGION, paid: payer !== null });
void loop();
process.on('SIGTERM', () => {
  stopping = true;
});
process.on('SIGINT', () => {
  stopping = true;
});
