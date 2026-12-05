import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { RedisClient } from '../../lib/redis.js';
import { MinerNetError } from '../miners/net.js';
import {
  AGENT_STALE_SECONDS,
  MAX_INFLIGHT,
  type AgentFrame,
  type ServerFrame,
  type TunnelRequest,
} from './protocol.js';

/**
 * Keeps the agents' WebSockets and tunnels HTTP requests through them.
 *
 * An agent is connected to exactly one API instance. Any instance can send it a request:
 * Redis holds `agent:at:<endpointId>` → the instance that has the socket (refreshed on every
 * heartbeat, expires after AGENT_STALE_SECONDS), and each instance listens on its own
 * pub/sub channel `agent:i:<instanceId>`. A request for an agent on another instance is
 * published to that instance, and the response frames come back on the requester's
 * channel. Requests to an agent on the same instance skip Redis.
 */

/** The part of a WebSocket the hub uses (ws.WebSocket satisfies it). */
export interface AgentSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface TunnelResponse {
  status: number;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array>;
}

type ResponseFrame = Extract<AgentFrame, { id: string }>;

type RelayMessage =
  | { k: 'req'; id: string; from: string; endpointId: string; req: TunnelRequest }
  | { k: 'cancel'; id: string; endpointId: string }
  | { k: 'frame'; frame: ResponseFrame };

interface Connection {
  endpointId: string;
  socket: AgentSocket;
  /** Requests sent to this agent → where their frames go (a local sink or another instance). */
  inflight: Map<string, { sink: Sink } | { relayTo: string }>;
  lastFrameAt: number;
}

interface Sink {
  onFrame(f: ResponseFrame): void;
  /** The agent went away or the relay failed before `end`. */
  fail(message: string): void;
}

export interface AgentHubEvents {
  onDisconnect?(endpointId: string): void;
}

const registryKey = (endpointId: string) => `agent:at:${endpointId}`;
const channelOf = (instanceId: string) => `agent:i:${instanceId}`;

// Deletes the registry entry only if it still names this instance (an agent may have
// reconnected to another one in the meantime).
const RELEASE_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

export interface AgentHub {
  readonly instanceId: string;
  /** Registers a socket for an endpoint (replacing an older one on this instance). */
  attach(endpointId: string, socket: AgentSocket): Promise<void>;
  /** Called for every frame the agent sends after `hello`. */
  receive(endpointId: string, socket: AgentSocket, frame: AgentFrame): Promise<void>;
  detach(endpointId: string, socket: AgentSocket): Promise<void>;
  /** Connected anywhere (this or another instance). */
  isConnected(endpointId: string): Promise<boolean>;
  request(endpointId: string, req: TunnelRequest, signal?: AbortSignal): Promise<TunnelResponse>;
  close(): Promise<void>;
}

export async function createAgentHub(deps: {
  redis: RedisClient;
  log?: FastifyBaseLogger;
  events?: AgentHubEvents;
}): Promise<AgentHub> {
  const instanceId = randomUUID();
  const { redis } = deps;
  const local = new Map<string, Connection>();
  /** Requests started on this instance, by id. */
  const sinks = new Map<string, Sink>();
  const sub = redis.duplicate();
  await sub.subscribe(channelOf(instanceId));

  const publish = (instance: string, msg: RelayMessage) =>
    redis.publish(channelOf(instance), JSON.stringify(msg)).catch((err: unknown) => {
      deps.log?.warn({ err }, 'agent relay publish failed');
    });

  /** Delivers a response frame to whoever is waiting for it. */
  function deliver(conn: Connection | undefined, frame: ResponseFrame) {
    const route = conn?.inflight.get(frame.id);
    if (!route) return;
    if (frame.t === 'end' || frame.t === 'err') conn?.inflight.delete(frame.id);
    if ('sink' in route) route.sink.onFrame(frame);
    else void publish(route.relayTo, { k: 'frame', frame });
  }

  function send(conn: Connection, frame: ServerFrame) {
    try {
      conn.socket.send(JSON.stringify(frame));
    } catch (err) {
      deps.log?.warn({ err, endpoint: conn.endpointId }, 'agent send failed');
    }
  }

  function dispatch(
    conn: Connection,
    id: string,
    req: TunnelRequest,
    route: { sink: Sink } | { relayTo: string },
  ) {
    if (conn.inflight.size >= MAX_INFLIGHT) {
      const message = 'The agent is busy.';
      if ('sink' in route) route.sink.fail(message);
      else void publish(route.relayTo, { k: 'frame', frame: { t: 'err', id, message } });
      return;
    }
    conn.inflight.set(id, route);
    send(conn, { t: 'req', id, ...req });
  }

  function cancelLocal(endpointId: string, id: string) {
    const conn = local.get(endpointId);
    if (conn?.inflight.delete(id)) send(conn, { t: 'cancel', id });
  }

  sub.on('message', (_channel: string, raw: string) => {
    let msg: RelayMessage;
    try {
      msg = JSON.parse(raw) as RelayMessage;
    } catch {
      return;
    }
    if (msg.k === 'frame') {
      const sink = sinks.get(msg.frame.id);
      sink?.onFrame(msg.frame);
    } else if (msg.k === 'req') {
      const conn = local.get(msg.endpointId);
      if (!conn) {
        void publish(msg.from, {
          k: 'frame',
          frame: { t: 'err', id: msg.id, message: 'The agent is not connected.' },
        });
        return;
      }
      dispatch(conn, msg.id, msg.req, { relayTo: msg.from });
    } else {
      cancelLocal(msg.endpointId, msg.id);
    }
  });

  // Close sockets that stopped sending (the TCP connection may be dead without a close).
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - AGENT_STALE_SECONDS * 1000;
    for (const conn of local.values()) {
      if (conn.lastFrameAt < cutoff) conn.socket.close(4008, 'heartbeat timeout');
    }
  }, 5_000);
  sweeper.unref();

  function failAll(conn: Connection, message: string) {
    for (const [id, route] of conn.inflight) {
      if ('sink' in route) route.sink.fail(message);
      else void publish(route.relayTo, { k: 'frame', frame: { t: 'err', id, message } });
    }
    conn.inflight.clear();
  }

  function makeSink(
    id: string,
    resolve: (r: TunnelResponse) => void,
    reject: (e: Error) => void,
  ): { sink: Sink; abort: (message: string) => void } {
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let state: 'waiting' | 'streaming' | 'done' = 'waiting';
    const finish = () => {
      state = 'done';
      sinks.delete(id);
    };
    const error = (message: string) => {
      const err = new MinerNetError('connection', message);
      if (state === 'waiting') reject(err);
      else if (state === 'streaming') controller?.error(err);
      finish();
    };
    const sink: Sink = {
      onFrame(f) {
        if (state === 'done') return;
        if (f.t === 'res' && state === 'waiting') {
          state = 'streaming';
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              controller = c;
            },
            cancel() {
              finish();
            },
          });
          resolve({ status: f.status, headers: f.headers, body });
        } else if (f.t === 'data' && state === 'streaming') {
          controller?.enqueue(new Uint8Array(Buffer.from(f.b64, 'base64')));
        } else if (f.t === 'end') {
          if (state === 'streaming') controller?.close();
          else reject(new MinerNetError('connection', 'The agent sent no response.'));
          finish();
        } else if (f.t === 'err') {
          error(f.message);
        }
      },
      fail: error,
    };
    return { sink, abort: error };
  }

  return {
    instanceId,

    async attach(endpointId, socket) {
      const old = local.get(endpointId);
      if (old) {
        failAll(old, 'The agent reconnected.');
        old.socket.close(4000, 'replaced by a new connection');
      }
      local.set(endpointId, { endpointId, socket, inflight: new Map(), lastFrameAt: Date.now() });
      await redis.set(registryKey(endpointId), instanceId, 'EX', AGENT_STALE_SECONDS);
    },

    async receive(endpointId, socket, frame) {
      const conn = local.get(endpointId);
      if (conn?.socket !== socket) return;
      conn.lastFrameAt = Date.now();
      if (frame.t === 'hb') {
        await redis.set(registryKey(endpointId), instanceId, 'EX', AGENT_STALE_SECONDS);
      } else if (frame.t !== 'hello') {
        deliver(conn, frame);
      }
    },

    async detach(endpointId, socket) {
      const conn = local.get(endpointId);
      if (conn?.socket !== socket) return;
      local.delete(endpointId);
      failAll(conn, 'The agent disconnected.');
      await redis.eval(RELEASE_SCRIPT, 1, registryKey(endpointId), instanceId).catch(() => 0);
      deps.events?.onDisconnect?.(endpointId);
    },

    async isConnected(endpointId) {
      if (local.has(endpointId)) return true;
      return (await redis.exists(registryKey(endpointId))) === 1;
    },

    request(endpointId, req, signal) {
      return new Promise<TunnelResponse>((resolve, reject) => {
        const id = randomUUID();
        const { sink, abort } = makeSink(id, resolve, reject);
        if (signal?.aborted) {
          reject(new MinerNetError('timeout', 'The request was cancelled.'));
          return;
        }
        sinks.set(id, sink);
        let where: string | null = null;
        signal?.addEventListener(
          'abort',
          () => {
            if (!sinks.has(id)) return;
            if (where === instanceId || where === null) cancelLocal(endpointId, id);
            else void publish(where, { k: 'cancel', id, endpointId });
            abort('The request was cancelled.');
          },
          { once: true },
        );
        const conn = local.get(endpointId);
        if (conn) {
          where = instanceId;
          dispatch(conn, id, req, { sink });
          return;
        }
        redis.get(registryKey(endpointId)).then(
          (instance) => {
            if (!sinks.has(id)) return;
            if (!instance) {
              abort('The agent is not connected.');
              return;
            }
            where = instance;
            void publish(instance, { k: 'req', id, from: instanceId, endpointId, req });
          },
          () => {
            abort('Could not reach the agent registry.');
          },
        );
      });
    },

    async close() {
      clearInterval(sweeper);
      for (const conn of [...local.values()]) {
        failAll(conn, 'The API is shutting down.');
        conn.socket.close(1012, 'server restarting');
        await redis
          .eval(RELEASE_SCRIPT, 1, registryKey(conn.endpointId), instanceId)
          .catch(() => 0);
      }
      local.clear();
      for (const s of sinks.values()) s.fail('The API is shutting down.');
      sinks.clear();
      sub.disconnect();
    },
  };
}
