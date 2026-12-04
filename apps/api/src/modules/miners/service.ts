import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '../../generated/prisma/client.js';
import { decryptSecret, platformKeyContext } from '../../lib/crypto/envelope.js';
import type { Db } from '../../lib/db.js';
import type { AgentHub } from '../agents/hub.js';
import {
  askSuitePrompt,
  runHealthCheck,
  runOnboarding,
  type MinerTarget,
  type OnboardingResult,
} from './checks.js';
import { SPOT_CHECK_SUITE, type SuitePrompt } from './suite.js';
import {
  HEALTH_FAILS_TO_PAUSE,
  INITIAL_TRUST,
  nextTrust,
  shouldSuspend,
  SPOT_WINDOW,
} from './trust.js';

export interface MinerServiceDeps {
  db: Db;
  masterKey: Buffer;
  allowPrivate: boolean;
  log?: FastifyBaseLogger;
  /** Reaches endpoints behind the Nacre agent (agent://<id>/v1). */
  agents?: AgentHub | null;
}

/** The key Nacre presents to a miner endpoint (vLLM `--api-key`). Shown to the miner once. */
export function newEndpointKey(): string {
  return `nmk_${randomBytes(32).toString('base64url')}`;
}

const endpointInclude = { routes: { include: { model: true } }, listing: true } as const;
export type EndpointRow = Prisma.ProviderGetPayload<{ include: typeof endpointInclude }>;

export async function loadEndpoint(db: Db, id: string): Promise<EndpointRow | null> {
  return db.provider.findFirst({ where: { id, kind: 'miner' }, include: endpointInclude });
}

export function listCheckableEndpoints(db: Db): Promise<EndpointRow[]> {
  return db.provider.findMany({
    where: {
      kind: 'miner',
      onboardedAt: { not: null },
      status: { in: ['active', 'paused'] },
      miner: { status: 'active' },
    },
    include: endpointInclude,
  });
}

function targetOf(deps: MinerServiceDeps, ep: EndpointRow): MinerTarget {
  const route = ep.routes[0];
  if (!route || !ep.platformKeyCiphertext || !ep.platformKeyWrappedKey) {
    throw new Error(`miner endpoint ${ep.id} has no declared model or key`);
  }
  return {
    baseUrl: ep.baseUrl,
    model: route.upstreamModelName,
    apiKey: decryptSecret(
      {
        ciphertext: Buffer.from(ep.platformKeyCiphertext),
        wrappedDataKey: Buffer.from(ep.platformKeyWrappedKey),
      },
      deps.masterKey,
      platformKeyContext(ep.id),
    ),
    allowPrivate: deps.allowPrivate,
    agents: deps.agents ?? null,
  };
}

async function suspend(deps: MinerServiceDeps, ep: EndpointRow, reason: string, message: string) {
  await deps.db.$transaction([
    deps.db.provider.update({ where: { id: ep.id }, data: { status: 'suspended' } }),
    deps.db.auditLog.create({
      data: { action: 'miner.endpoint.suspended', target: ep.id, meta: { reason, message } },
    }),
  ]);
  deps.log?.warn({ endpoint: ep.id, reason }, 'miner endpoint suspended');
}

export async function onboardEndpoint(
  deps: MinerServiceDeps,
  ep: EndpointRow,
): Promise<OnboardingResult> {
  const result = await runOnboarding(targetOf(deps, ep));
  await deps.db.$transaction([
    deps.db.minerCheck.create({
      data: {
        providerId: ep.id,
        kind: 'onboarding',
        passed: result.passed,
        detail: { steps: result.steps } as unknown as Prisma.InputJsonObject,
        latencyMs: result.latencyMs,
      },
    }),
    deps.db.provider.update({
      where: { id: ep.id },
      data: result.passed
        ? {
            status: 'active',
            onboardedAt: new Date(),
            healthFailures: 0,
            lastHealthAt: new Date(),
            // First onboarding starts at the floor; re-onboarding keeps what was earned.
            trustScore: ep.onboardedAt ? Math.max(ep.trustScore, INITIAL_TRUST) : INITIAL_TRUST,
          }
        : { status: 'paused', onboardedAt: null },
    }),
  ]);
  return result;
}

/**
 * Health: the endpoint must still list exactly its declared model. Failures pause it
 * after HEALTH_FAILS_TO_PAUSE in a row; a model swap suspends it at once. Only failures
 * and recoveries are stored, so a healthy fleet does not fill the table.
 */
export async function healthCheckEndpoint(
  deps: MinerServiceDeps,
  ep: EndpointRow,
): Promise<'active' | 'paused' | 'suspended'> {
  const r = await runHealthCheck(targetOf(deps, ep));
  const now = new Date();
  if (r.mismatch) {
    await deps.db.minerCheck.create({
      data: {
        providerId: ep.id,
        kind: 'health',
        passed: false,
        detail: { message: r.message },
        latencyMs: r.latencyMs ?? null,
      },
    });
    await suspend(deps, ep, 'model_mismatch', r.message);
    return 'suspended';
  }
  if (r.ok) {
    const recovered = ep.healthFailures > 0;
    await deps.db.provider.update({
      where: { id: ep.id },
      data: {
        healthFailures: 0,
        lastHealthAt: now,
        ...(ep.status === 'paused' ? { status: 'active' } : {}),
      },
    });
    if (recovered) {
      await deps.db.minerCheck.create({
        data: {
          providerId: ep.id,
          kind: 'health',
          passed: true,
          detail: { message: 'Recovered.' },
          latencyMs: r.latencyMs ?? null,
        },
      });
    }
    return 'active';
  }
  const failures = ep.healthFailures + 1;
  const status = failures >= HEALTH_FAILS_TO_PAUSE && ep.status === 'active' ? 'paused' : ep.status;
  await deps.db.$transaction([
    deps.db.minerCheck.create({
      data: {
        providerId: ep.id,
        kind: 'health',
        passed: false,
        detail: { message: r.message },
        latencyMs: r.latencyMs ?? null,
      },
    }),
    deps.db.provider.update({
      where: { id: ep.id },
      data: {
        healthFailures: failures,
        lastHealthAt: now,
        status,
      },
    }),
  ]);
  return status === 'suspended' ? 'suspended' : status;
}

/** Spot check: one known-answer prompt; moves trust and may suspend. */
export async function spotCheckEndpoint(
  deps: MinerServiceDeps,
  ep: EndpointRow,
  prompt: SuitePrompt = SPOT_CHECK_SUITE[
    Math.floor(Math.random() * SPOT_CHECK_SUITE.length)
  ] as SuitePrompt,
): Promise<boolean> {
  const a = await askSuitePrompt(targetOf(deps, ep), prompt);
  const trust = nextTrust(ep.trustScore, a.ok);
  await deps.db.$transaction([
    deps.db.minerCheck.create({
      data: {
        providerId: ep.id,
        kind: 'spot',
        passed: a.ok,
        detail: { prompt: prompt.id, message: a.message },
        latencyMs: a.latencyMs ?? null,
      },
    }),
    deps.db.provider.update({
      where: { id: ep.id },
      data: { trustScore: trust, lastSpotCheckAt: new Date() },
    }),
  ]);
  if (a.mismatch) {
    await suspend(deps, ep, 'model_mismatch', a.message);
    return false;
  }
  if (!a.ok) {
    const recent = await deps.db.minerCheck.findMany({
      where: { providerId: ep.id, kind: 'spot' },
      orderBy: { createdAt: 'desc' },
      take: SPOT_WINDOW,
      select: { passed: true },
    });
    if (shouldSuspend(recent.map((c) => c.passed))) {
      await suspend(deps, ep, 'spot_checks_failed', 'Too many failed spot checks.');
    }
  }
  return a.ok;
}
