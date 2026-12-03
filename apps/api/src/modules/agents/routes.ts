import { readFile } from 'node:fs/promises';
import websocket from '@fastify/websocket';
import type { PearlNetwork } from '@nacre/wallet-core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from '../../lib/db.js';
import { AppError } from '../../lib/errors.js';
import type { RedisClient } from '../../lib/redis.js';
import { loadEndpoint, onboardEndpoint, type MinerServiceDeps } from '../miners/service.js';
import type { AgentHub } from './hub.js';
import {
  agentFrame,
  HEARTBEAT_SECONDS,
  hashAgentToken,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  type AgentInfo,
  type ServerFrame,
} from './protocol.js';

export interface AgentRouteDeps {
  db: Db;
  redis: RedisClient;
  hub: AgentHub;
  network: PearlNetwork;
  /** For onboarding agent endpoints automatically once vLLM is up. */
  minerDeps: MinerServiceDeps;
  images: { agent: string; miner: string; node: string };
  publicUrl: string | undefined;
}

const HELLO_TIMEOUT_MS = 10_000;
/** agent_info / agent_seen_at are written at most this often per agent (plus on changes). */
const SEEN_WRITE_MS = 60_000;
/** Automatic onboarding of a connected agent is retried at most this often. */
const AUTO_ONBOARD_EVERY_S = 120;
// The installer lives with the agent (apps/agent/install.sh). This file is at
// apps/api/{src,dist}/modules/agents, so both resolve to apps/agent.
const INSTALL_SCRIPT = new URL('../../../../agent/install.sh', import.meta.url);

/** Public base URL of this API (API_PUBLIC_URL, else the request's own scheme and host). */
export function apiBaseUrl(req: FastifyRequest, publicUrl: string | undefined): string {
  return (publicUrl ?? `${req.protocol}://${req.host}`).replace(/\/$/, '');
}

/** The one line a miner runs on the GPU box. The token goes in the environment, not argv. */
export function installCommand(base: string, token: string): string {
  return `curl -fsSL ${base}/agent/install.sh | sudo NACRE_TOKEN='${token}' bash`;
}

function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer nat_') ? h.slice('Bearer '.length) : null;
}

export async function agentRoutes(app: FastifyInstance, deps: AgentRouteDeps): Promise<void> {
  const { db, hub } = deps;
  await app.register(websocket, { options: { maxPayload: MAX_FRAME_BYTES } });

  /** The endpoint an agent token belongs to; refuses suspended endpoints and miners. */
  async function endpointOfToken(req: FastifyRequest) {
    const token = bearer(req);
    const ep = token
      ? await db.provider.findUnique({
          where: { agentTokenHash: hashAgentToken(token) },
          include: { miner: true, routes: true },
        })
      : null;
    if (ep?.kind !== 'miner' || ep.connection !== 'agent') {
      throw new AppError(401, 'authentication_error', 'Invalid agent token.', {
        code: 'invalid_agent_token',
      });
    }
    if (ep.status === 'suspended' || ep.miner?.status !== 'active') {
      throw new AppError(403, 'permission_error', 'This miner endpoint is suspended.', {
        code: 'endpoint_suspended',
      });
    }
    return ep;
  }

  const publicBase = (req: FastifyRequest) => apiBaseUrl(req, deps.publicUrl);

  /** What the installer needs to set up the box. Contains no secret. */
  app.get('/agent/v1/config', async (req) => {
    const ep = await endpointOfToken(req);
    const base = publicBase(req);
    return {
      endpointId: ep.id,
      network: deps.network,
      model: ep.routes[0]?.upstreamModelName ?? null,
      rewardAddress: ep.miner?.payoutAddress ?? null,
      connectUrl: `${base.replace(/^http/, 'ws')}/agent/v1/connect`,
      images: deps.images,
      heartbeatSeconds: HEARTBEAT_SECONDS,
    };
  });

  /** `curl -fsSL <api>/agent/install.sh | sudo NACRE_TOKEN=nat_… bash` */
  app.get('/agent/install.sh', async (req, reply) => {
    let script: string;
    try {
      script = await readFile(INSTALL_SCRIPT, 'utf8');
    } catch {
      throw new AppError(404, 'not_found_error', 'The installer is not available here.', {
        code: 'installer_missing',
      });
    }
    return reply
      .type('text/x-shellscript; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(script.replaceAll('__NACRE_API_URL__', publicBase(req)));
  });

  async function maybeOnboard(endpointId: string) {
    const ep = await loadEndpoint(db, endpointId);
    if (!ep || ep.onboardedAt || ep.status === 'suspended') return;
    const auto = await deps.redis.set(
      `agent-onboard:${ep.id}`,
      '1',
      'EX',
      AUTO_ONBOARD_EVERY_S,
      'NX',
    );
    if (auto !== 'OK') return;
    // Shares the manual "Run checks" cooldown, so the two never overlap.
    if ((await deps.redis.set(`miner-onboard:${ep.id}`, '1', 'EX', 30, 'NX')) !== 'OK') return;
    const result = await onboardEndpoint(deps.minerDeps, ep);
    app.log.info({ endpoint: ep.id, passed: result.passed }, 'agent endpoint onboarding');
  }

  app.get(
    '/agent/v1/connect',
    {
      websocket: true,
      preValidation: async (req) => {
        await endpointOfToken(req);
      },
    },
    (socket, req) => {
      let endpointId: string | null = null;
      let info: AgentInfo | null = null;
      let lastWrite = 0;
      const helloTimer = setTimeout(() => {
        socket.close(4002, 'expected hello');
      }, HELLO_TIMEOUT_MS);

      const persist = async (force: boolean) => {
        if (!endpointId || !info || (!force && Date.now() - lastWrite < SEEN_WRITE_MS)) return;
        lastWrite = Date.now();
        // A rotated token, or a suspension, ends the session within SEEN_WRITE_MS.
        if (!(await endpointOfToken(req).catch(() => null))) {
          socket.close(4401, 'agent token revoked or endpoint suspended');
          return;
        }
        await db.provider.update({
          where: { id: endpointId },
          data: { agentInfo: info, agentSeenAt: new Date() },
        });
      };

      socket.on('message', (raw: Buffer, isBinary: boolean) => {
        void (async () => {
          let frame;
          try {
            if (isBinary) throw new Error('binary');
            frame = agentFrame.parse(JSON.parse(raw.toString('utf8')));
          } catch {
            socket.close(4400, 'invalid frame');
            return;
          }
          if (!endpointId) {
            if (frame.t !== 'hello') {
              socket.close(4002, 'expected hello');
              return;
            }
            clearTimeout(helloTimer);
            if (frame.protocol !== PROTOCOL_VERSION) {
              socket.close(4426, 'unsupported protocol version; update the agent');
              return;
            }
            // Re-checked here: the token may have been rotated since the upgrade.
            const ep = await endpointOfToken(req).catch(() => null);
            if (!ep) {
              socket.close(4401, 'invalid agent token');
              return;
            }
            endpointId = ep.id;
            info = frame.info;
            await hub.attach(ep.id, socket);
            await db.provider.update({
              where: { id: ep.id },
              data: {
                agentInfo: info,
                agentConnectedAt: new Date(),
                agentSeenAt: new Date(),
              },
            });
            lastWrite = Date.now();
            const welcome: ServerFrame = {
              t: 'welcome',
              protocol: PROTOCOL_VERSION,
              endpointId: ep.id,
              model: ep.routes[0]?.upstreamModelName ?? null,
              heartbeatSeconds: HEARTBEAT_SECONDS,
            };
            socket.send(JSON.stringify(welcome));
            app.log.info({ endpoint: ep.id, version: info.version }, 'agent connected');
            if (info.vllmHealthy) await maybeOnboard(ep.id);
            return;
          }
          if (frame.t === 'hello') return;
          await hub.receive(endpointId, socket, frame);
          if (frame.t === 'hb' && info) {
            const changed = info.vllmHealthy !== frame.vllmHealthy;
            info = { ...info, vllmHealthy: frame.vllmHealthy, node: frame.node };
            await persist(changed);
            if (frame.vllmHealthy) await maybeOnboard(endpointId);
          }
        })().catch((err: unknown) => {
          app.log.error({ err, endpoint: endpointId }, 'agent frame handling failed');
        });
      });

      socket.on('close', () => {
        clearTimeout(helloTimer);
        if (!endpointId) return;
        const id = endpointId;
        void (async () => {
          await hub.detach(id, socket);
          // Only clear the connection time if no newer socket took over.
          if (!(await hub.isConnected(id))) {
            await db.provider.update({ where: { id }, data: { agentConnectedAt: null } });
          }
          app.log.info({ endpoint: id }, 'agent disconnected');
        })().catch((err: unknown) => {
          app.log.error({ err, endpoint: id }, 'agent close handling failed');
        });
      });
    },
  );
}
