/**
 * A paid Next.js route handler: $0.10 per report, settled before the response is sent.
 * The same `withPayment` wrapper works in any fetch-style runtime (Bun, Deno, Workers).
 */
import { createAetherPay } from '@aetherpay/server';
import { withPayment } from '@aetherpay/server/fetch';

const aether = createAetherPay({
  payTo: process.env.PAY_TO ?? '0x0000000000000000000000000000000000000000',
  networks: ['base-sepolia'],
  ...(process.env.AETHERPAY_SERVER_KEY ? { apiKey: process.env.AETHERPAY_SERVER_KEY } : {}),
});

export const GET = withPayment(
  aether,
  { price: '$0.10', description: 'Market report', mimeType: 'application/json' },
  (req: Request) => {
    const topic = new URL(req.url).searchParams.get('topic') ?? 'stablecoins';
    return Response.json({
      topic,
      headline: `${topic}: volumes up 12% week over week`,
      generatedAt: new Date(),
    });
  },
);
