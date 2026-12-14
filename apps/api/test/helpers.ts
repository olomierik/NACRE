import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { generateApiKey, type PolicyRulesInput } from '@aetherpay/core';
import { createPrisma, type PrismaClient } from '@aetherpay/db';
import type { FacilitatorEndpoint } from '@aetherpay/router';
import { serve, type ServerType } from '@hono/node-server';
import { pino } from 'pino';
import { createApp, type AppDeps } from '../src/app.js';
import { FacilitatorRegistry } from '../src/services/facilitators.js';

export const TEST_DB =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@127.0.0.1:55432/aetherpay_test';
export const ENCRYPTION_KEY = randomBytes(32);
export const logger = pino({ level: process.env.TEST_LOG_LEVEL ?? 'silent' });

let prisma: PrismaClient | undefined;
export function db(): PrismaClient {
  prisma ??= createPrisma({ connectionString: TEST_DB, max: 30 });
  return prisma;
}

export async function resetDb(): Promise<void> {
  await db().$executeRawUnsafe(
    `TRUNCATE "Project", "User", "FacilitatorObservation", "Monitor", "SkillModelCall" RESTART IDENTITY CASCADE`,
  );
}

export interface Fixture {
  projectId: string;
  agentId: string;
  agentKey: string;
  serverKey: string;
}

export async function createFixture(
  opts: {
    projectPolicy?: PolicyRulesInput;
    agentPolicy?: PolicyRulesInput;
    agentName?: string;
  } = {},
): Promise<Fixture> {
  const p = db();
  const project = await p.project.create({ data: { name: 'Test project' } });
  const agent = await p.agent.create({
    data: { projectId: project.id, name: opts.agentName ?? 'research-bot' },
  });
  const agentKey = generateApiKey('agent');
  const serverKey = generateApiKey('server');
  await p.apiKey.createMany({
    data: [
      {
        projectId: project.id,
        agentId: agent.id,
        kind: 'AGENT',
        name: 'agent key',
        prefix: agentKey.displayPrefix,
        hash: agentKey.hash,
      },
      {
        projectId: project.id,
        kind: 'SERVER',
        name: 'server key',
        prefix: serverKey.displayPrefix,
        hash: serverKey.hash,
      },
    ],
  });
  if (opts.projectPolicy) {
    await p.policy.create({
      data: { projectId: project.id, name: 'global', rules: opts.projectPolicy },
    });
  }
  if (opts.agentPolicy) {
    await p.policy.create({
      data: {
        projectId: project.id,
        agentId: agent.id,
        name: 'agent',
        rules: opts.agentPolicy,
      },
    });
  }
  return {
    projectId: project.id,
    agentId: agent.id,
    agentKey: agentKey.key,
    serverKey: serverKey.key,
  };
}

export async function addAgent(projectId: string, name: string) {
  const agent = await db().agent.create({ data: { projectId, name } });
  const key = generateApiKey('agent');
  await db().apiKey.create({
    data: {
      projectId,
      agentId: agent.id,
      kind: 'AGENT',
      name,
      prefix: key.displayPrefix,
      hash: key.hash,
    },
  });
  return { agentId: agent.id, agentKey: key.key };
}

export interface RunningApi {
  url: string;
  registry: FacilitatorRegistry;
  close: () => Promise<void>;
}

export async function startApi(
  facilitators: FacilitatorEndpoint[] = [],
  extra: Partial<AppDeps> = {},
): Promise<RunningApi> {
  const registry = new FacilitatorRegistry({
    prisma: db(),
    encryptionKey: ENCRYPTION_KEY,
    logger,
    defaults: facilitators,
  });
  const app = createApp({
    prisma: db(),
    logger,
    registry,
    authorizationTtlSeconds: 600,
    rateLimitPerSecond: 10_000,
    ...extra,
  });
  const server: ServerType = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => {
      resolve(s);
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://localhost:${String(port)}`,
    registry,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

export const USDC_BASE_SEPOLIA = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const NETWORK = 'eip155:84532';

/** An authorize body for `usd` dollars of Base Sepolia USDC. */
export function intent(usd: number, extra: Record<string, unknown> = {}) {
  return {
    url: 'https://api.weather.example/v1/today',
    method: 'GET',
    scheme: 'exact',
    network: NETWORK,
    asset: USDC_BASE_SEPOLIA,
    amount: String(Math.round(usd * 1_000_000)),
    payTo: '0x2222222222222222222222222222222222222222',
    ...extra,
  };
}

export async function call(
  api: RunningApi,
  method: string,
  path: string,
  key: string | undefined,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${api.url}${path}`, {
    method,
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
