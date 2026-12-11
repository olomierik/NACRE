/**
 * Hono API that charges per call, on Base and Solana.
 *
 *   PAY_TO_EVM=0x... PAY_TO_SOLANA=... AETHERPAY_SERVER_KEY=ap_sk_... pnpm start
 */
import { serve } from '@hono/node-server';
import { createAetherPay } from '@aetherpay/server';
import { aetherpayHono } from '@aetherpay/server/hono';
import { Hono } from 'hono';

const evm = process.env.PAY_TO_EVM;
const svm = process.env.PAY_TO_SOLANA;
if (!evm && !svm) throw new Error('Set PAY_TO_EVM and/or PAY_TO_SOLANA');

const aether = createAetherPay({
  payTo: { ...(evm ? { evm } : {}), ...(svm ? { svm } : {}) },
  networks: [...(evm ? ['base-sepolia'] : []), ...(svm ? ['solana-devnet'] : [])],
  ...(process.env.AETHERPAY_SERVER_KEY ? { apiKey: process.env.AETHERPAY_SERVER_KEY } : {}),
});

const app = new Hono();
app.use(
  aetherpayHono(aether, {
    'GET /joke': { price: '$0.005', description: 'A programming joke' },
    // Per-route network override: this one is Base only.
    'GET /quote/*': { price: '$0.02', networks: ['base-sepolia'] },
  }),
);
app.get('/joke', (c) => c.json({ joke: 'An agent walks into a bar. It pays the 402 first.' }));
app.get('/quote/:symbol', (c) => c.json({ symbol: c.req.param('symbol'), price: 123.45 }));
app.get('/health', (c) => c.json({ ok: true }));

const port = Number(process.env.PORT ?? 3002);
serve({ fetch: app.fetch, port });
console.log(`Paid Hono API on http://localhost:${String(port)}`);
