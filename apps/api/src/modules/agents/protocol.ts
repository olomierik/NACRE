import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

/**
 * Nacre agent protocol (M13). The agent on a miner's GPU box opens an outbound WebSocket to
 * `GET /agent/v1/connect` with `Authorization: Bearer nat_…`; it needs no inbound port.
 * Every frame is one JSON text message with a `t` (type) field.
 *
 * Agent → API: `hello` once, then `hb` every HEARTBEAT_SECONDS, and for each tunnelled
 * request `res` (status and headers), any number of `data` (base64 body bytes), then `end`
 * or `err`.
 * API → agent: `welcome` after `hello`, `req` to forward one HTTP request to the local vLLM
 * server, `cancel` when the caller gave up.
 *
 * The agent forwards only the vLLM paths in AGENT_PATHS, to 127.0.0.1, adding its own local
 * vLLM key; Nacre never holds that key. apps/agent/nacre_agent/protocol.py mirrors this file.
 */
export const PROTOCOL_VERSION = 1;
export const HEARTBEAT_SECONDS = 15;
/** The agent is treated as gone after this long without a frame. */
export const AGENT_STALE_SECONDS = 45;
/** Largest frame either side accepts. Bodies are streamed in smaller `data` frames. */
export const MAX_FRAME_BYTES = 1024 * 1024;
/** Requests one agent may have in flight; more are refused before they are sent. */
export const MAX_INFLIGHT = 32;
export const AGENT_PATHS = ['/health', '/v1/models', '/v1/chat/completions'] as const;

const id = z.string().min(1).max(64);
const headers = z.record(z.string().max(100), z.string().max(4096));

const gpu = z.object({
  name: z.string().max(200),
  memoryMiB: z.number().int().nonnegative(),
  computeCap: z.string().max(10),
  driver: z.string().max(40).optional(),
});

/** What the agent reports about itself. Never contains a secret. */
export const agentInfoSchema = z.object({
  version: z.string().max(40),
  gpus: z.array(gpu).max(16),
  model: z.string().max(200).nullable(),
  /** Pearl node sync state (null when the miner uses a pool or the node is unreachable). */
  node: z
    .object({
      height: z.number().int().nonnegative(),
      headers: z.number().int().nonnegative(),
      synced: z.boolean(),
      peers: z.number().int().nonnegative(),
    })
    .nullable(),
  pool: z.boolean().default(false),
  vllmHealthy: z.boolean(),
  images: z.record(z.string().max(40), z.string().max(300)).default({}),
});
export type AgentInfo = z.infer<typeof agentInfoSchema>;

export const agentFrame = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), protocol: z.number().int(), info: agentInfoSchema }),
  z.object({
    t: z.literal('hb'),
    vllmHealthy: z.boolean(),
    node: agentInfoSchema.shape.node,
    inflight: z.number().int().nonnegative(),
  }),
  z.object({ t: z.literal('res'), id, status: z.number().int().min(100).max(599), headers }),
  z.object({ t: z.literal('data'), id, b64: z.string() }),
  z.object({ t: z.literal('end'), id }),
  z.object({ t: z.literal('err'), id, message: z.string().max(500) }),
]);
export type AgentFrame = z.infer<typeof agentFrame>;

export interface TunnelRequest {
  method: 'GET' | 'POST';
  path: (typeof AGENT_PATHS)[number];
  headers: Record<string, string>;
  /** UTF-8 request body (JSON), if any. */
  body?: string;
}

export type ServerFrame =
  | {
      t: 'welcome';
      protocol: number;
      endpointId: string;
      model: string | null;
      heartbeatSeconds: number;
    }
  | ({ t: 'req'; id: string } & TunnelRequest)
  | { t: 'cancel'; id: string };

/** Agent tokens: `nat_` + 32 random bytes, stored as SHA-256 + a visible prefix (CLAUDE.md rule 7). */
export function newAgentToken(): { token: string; hash: string; prefix: string } {
  const token = `nat_${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashAgentToken(token), prefix: token.slice(0, 8) };
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function isAgentPath(path: string): path is TunnelRequest['path'] {
  return (AGENT_PATHS as readonly string[]).includes(path);
}

/** baseUrl of an agent endpoint; the gateway and checks recognise the scheme. */
export function agentBaseUrl(providerId: string): string {
  return `agent://${providerId}/v1`;
}

export function agentIdOf(url: string): string | null {
  const m = /^agent:\/\/([0-9a-f-]{36})(?:\/|$)/.exec(url);
  return m?.[1] ?? null;
}
