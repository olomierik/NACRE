/**
 * Express API that charges per call in USDC via x402.
 *
 *   PAY_TO=0xYourAddress AETHERPAY_SERVER_KEY=ap_sk_... pnpm start
 *
 * Without AETHERPAY_SERVER_KEY it runs standalone against the x402.org testnet
 * facilitator; with it, payments show up in the dashboard and fire webhooks.
 */
import { createAetherPay } from '@aetherpay/server';
import { aetherpayExpress } from '@aetherpay/server/express';
import express from 'express';

const payTo = process.env.PAY_TO;
if (!payTo) throw new Error('Set PAY_TO to the address that should receive payments');

const aether = createAetherPay({
  payTo,
  networks: (process.env.NETWORKS ?? 'base-sepolia').split(','),
  ...(process.env.AETHERPAY_SERVER_KEY ? { apiKey: process.env.AETHERPAY_SERVER_KEY } : {}),
});

const app = express();

app.use(
  aetherpayExpress(aether, {
    'GET /forecast': { price: '$0.01', description: 'Three-day forecast for a city' },
    'POST /summarize': { price: '$0.05', description: 'Summarize a document' },
  }),
);

app.get('/forecast', (req, res) => {
  const city = typeof req.query.city === 'string' ? req.query.city : 'Lagos';
  res.json({
    city,
    days: [
      { high: 31, low: 24, sky: 'sunny' },
      { high: 30, low: 24, sky: 'storms' },
    ],
  });
});

app.post('/summarize', express.json({ limit: '100kb' }), (req, res) => {
  const text = typeof req.body?.text === 'string' ? (req.body.text as string) : '';
  res.json({
    summary: text
      .split(/(?<=[.!?])\s/)
      .slice(0, 2)
      .join(' '),
  });
});

app.get('/health', (_req, res) => res.json({ ok: true }));

const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, () => {
  console.log(
    `Paid API on http://localhost:${String(port)} (try GET /forecast without paying: 402)`,
  );
});

process.on('SIGTERM', () => {
  server.close();
  void aether.flush();
});
