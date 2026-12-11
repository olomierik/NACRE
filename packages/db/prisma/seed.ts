/**
 * Development seed: a demo user, one project with three agents, policies, API keys and
 * 30 days of synthetic payments, so the dashboard has something to show.
 *
 * All payments created here are SYNTHETIC (fake hosts and transaction hashes). Refuses
 * to run when NODE_ENV=production. Sign in to the dashboard with the demo email using
 * the dev login (AUTH_DEV_LOGIN=true).
 *
 *   DATABASE_URL=postgresql://... pnpm db:seed
 */
/* eslint-disable no-console -- CLI script: output is the point. */
import { generateApiKey, NETWORKS } from '@aetherpay/core';
import { createPrisma } from '../src/client.js';
import type { Prisma } from '../src/generated/prisma/client.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed a production database.');
  process.exit(1);
}

const DEMO_EMAIL = process.env.SEED_EMAIL ?? 'demo@aetherpay.dev';
const prisma = createPrisma();

/** Deterministic PRNG so the demo looks the same on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const rand = rng(42);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
const hex = (n: number) =>
  Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');

const HOSTS = [
  { host: 'api.weather.example', path: '/v1/forecast', price: 10_000n },
  { host: 'data.markets.example', path: '/quotes', price: 50_000n },
  { host: 'search.example.com', path: '/search', price: 5_000n },
  { host: 'llm.example.ai', path: '/v1/complete', price: 120_000n },
  { host: 'images.example.net', path: '/render', price: 250_000n },
];
const SELLER_ROUTES = ['/premium/report', '/api/forecast', '/api/translate'];
const DENY_CODES = [
  'DAILY_LIMIT',
  'DOMAIN_NOT_ALLOWED',
  'PER_REQUEST_LIMIT',
  'RATE_LIMIT',
  'AGENT_PAUSED',
];

async function main(): Promise<void> {
  const user = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    create: { email: DEMO_EMAIL, name: 'Demo' },
    update: {},
  });
  const existing = await prisma.project.findFirst({
    where: { name: 'Demo project', members: { some: { userId: user.id } } },
  });
  if (existing) await prisma.project.delete({ where: { id: existing.id } });

  const project = await prisma.project.create({
    data: {
      name: 'Demo project',
      payToEvm: '0x209693Bc6afc0C5328bA36FaF03C514EF312287C',
      members: { create: { userId: user.id, role: 'OWNER' } },
    },
  });

  const agentDefs = [
    {
      name: 'research-bot',
      description: 'Buys market data and search results for reports',
      daily: '5',
    },
    { name: 'weather-agent', description: 'Pays per forecast call', daily: '1' },
    { name: 'image-pipeline', description: 'Renders images on demand', daily: '20' },
  ];
  const agents = [];
  for (const def of agentDefs) {
    agents.push(
      await prisma.agent.create({
        data: {
          projectId: project.id,
          name: def.name,
          description: def.description,
          policies: {
            create: {
              projectId: project.id,
              name: 'Budget',
              rules: {
                version: 1,
                limits: { daily: def.daily, perRequest: '0.5' },
                allow: {},
                deny: {},
              },
              compiledBy: 'manual',
            },
          },
        },
      }),
    );
  }
  await prisma.policy.create({
    data: {
      projectId: project.id,
      name: 'Company guardrails',
      sourceText:
        'Never spend more than $500 a month across all agents. USDC on Base or Base Sepolia only.',
      compiledBy: 'heuristic/rules-v1',
      rules: {
        version: 1,
        limits: { monthly: '500' },
        allow: { networks: [NETWORKS.base, NETWORKS.baseSepolia] },
        deny: {},
      },
    },
  });

  const keys: string[] = [];
  const server = generateApiKey('server');
  keys.push(`server key: ${server.key}`);
  await prisma.apiKey.create({
    data: {
      projectId: project.id,
      kind: 'SERVER',
      name: 'Seed server key',
      prefix: server.displayPrefix,
      hash: server.hash,
    },
  });
  for (const a of agents) {
    const k = generateApiKey('agent');
    keys.push(`${a.name}: ${k.key}`);
    await prisma.apiKey.create({
      data: {
        projectId: project.id,
        kind: 'AGENT',
        agentId: a.id,
        name: 'Seed key',
        prefix: k.displayPrefix,
        hash: k.hash,
      },
    });
  }

  const now = Date.now();
  const payments: Prisma.PaymentCreateManyInput[] = [];
  for (let day = 29; day >= 0; day--) {
    const growth = 1 + (29 - day) / 15;
    const count = Math.round((8 + rand() * 10) * growth);
    for (let i = 0; i < count; i++) {
      const createdAt = new Date(now - day * 86_400_000 - Math.floor(rand() * 86_400_000));
      if (createdAt.getTime() > now) continue;
      const outbound = rand() < 0.62;
      const network =
        rand() < 0.8 ? NETWORKS.base : pick([NETWORKS.arbitrum, NETWORKS.polygon, NETWORKS.solana]);
      if (outbound) {
        const target = pick(HOSTS);
        const agent = pick(agents);
        const roll = rand();
        const status = roll < 0.86 ? 'SETTLED' : roll < 0.96 ? 'DENIED' : 'FAILED';
        payments.push({
          projectId: project.id,
          agentId: agent.id,
          direction: 'OUTBOUND' as const,
          status: status,
          url: `https://${target.host}${target.path}`,
          host: target.host,
          method: 'GET',
          scheme: 'exact',
          network,
          asset: 'USDC',
          payTo: `0x${hex(40)}`,
          payer: `0x${hex(40)}`,
          amount: target.price.toString(),
          amountMicros: target.price,
          transaction: status === 'SETTLED' ? `0x${hex(64)}` : null,
          denyCode: status === 'DENIED' ? pick(DENY_CODES) : null,
          errorReason: status === 'FAILED' ? 'insufficient_funds' : null,
          facilitatorId: status === 'DENIED' ? null : pick(['x402.org', 'cdp', 'payai']),
          latencyMs: 300 + Math.floor(rand() * 1500),
          createdAt,
          settledAt: status === 'SETTLED' ? createdAt : null,
        });
      } else {
        const route = pick(SELLER_ROUTES);
        const price = pick([10_000n, 20_000n, 100_000n]);
        const status = rand() < 0.95 ? 'SETTLED' : 'FAILED';
        payments.push({
          projectId: project.id,
          agentId: null,
          direction: 'INBOUND' as const,
          status: status,
          url: `https://api.demo-seller.example${route}`,
          host: 'api.demo-seller.example',
          method: 'GET',
          scheme: 'exact',
          network,
          asset: 'USDC',
          payTo: project.payToEvm ?? '',
          payer: `0x${hex(40)}`,
          amount: price.toString(),
          amountMicros: price,
          transaction: status === 'SETTLED' ? `0x${hex(64)}` : null,
          denyCode: null,
          errorReason: status === 'FAILED' ? 'invalid_signature' : null,
          facilitatorId: pick(['x402.org', 'cdp']),
          latencyMs: 400 + Math.floor(rand() * 1200),
          externalId: `seed-${hex(24)}`,
          createdAt,
          settledAt: status === 'SETTLED' ? createdAt : null,
        });
      }
    }
  }
  await prisma.payment.createMany({ data: payments });

  const obs = [];
  for (let i = 0; i < 400; i++) {
    const f = pick(['x402.org', 'cdp', 'payai']);
    const base = f === 'cdp' ? 450 : f === 'payai' ? 700 : 900;
    obs.push({
      projectId: project.id,
      facilitatorId: f,
      operation: rand() < 0.5 ? 'verify' : 'settle',
      network: NETWORKS.base,
      ok: rand() > (f === 'payai' ? 0.08 : 0.015),
      latencyMs: Math.round(base * (0.6 + rand())),
      occurredAt: new Date(now - Math.floor(rand() * 3_500_000)),
    });
  }
  await prisma.facilitatorObservation.createMany({ data: obs });

  console.log(
    `Seeded "${project.name}" (${project.id}) for ${DEMO_EMAIL}: ${String(payments.length)} synthetic payments.`,
  );
  console.log('API keys (shown once, only hashes are stored):');
  for (const k of keys) console.log(`  ${k}`);
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
