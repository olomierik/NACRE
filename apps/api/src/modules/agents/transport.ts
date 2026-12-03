import { MinerNetError, type MinerResponse } from '../miners/net.js';
import type { AgentHub } from './hub.js';
import { agentIdOf, isAgentPath, type TunnelRequest } from './protocol.js';

/** Request headers passed through to vLLM. The agent adds its own Authorization. */
const FORWARDED_HEADERS = ['accept', 'content-type'];

function requestOf(url: string, init?: RequestInit): { endpointId: string; req: TunnelRequest } {
  const endpointId = agentIdOf(url);
  const path = new URL(url.replace(/^agent:/, 'http:')).pathname;
  if (!endpointId || !isAgentPath(path)) {
    throw new MinerNetError('connection', 'This path is not available through the agent.');
  }
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    throw new MinerNetError('connection', 'Only GET and POST go through the agent.');
  }
  const given = new Headers(init?.headers);
  const headers: Record<string, string> = {};
  for (const name of FORWARDED_HEADERS) {
    const v = given.get(name);
    if (v) headers[name] = v;
  }
  if (init?.body !== undefined && init.body !== null && typeof init.body !== 'string') {
    throw new TypeError('agent requests take a string body');
  }
  return {
    endpointId,
    req: { method, path, headers, ...(init?.body ? { body: init.body } : {}) },
  };
}

/** `fetch` for agent://<endpointId>/v1/... URLs, used by the gateway's provider adapters. */
export function agentFetch(hub: AgentHub) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const { endpointId, req } = requestOf(url, init);
    const res = await hub.request(endpointId, req, init?.signal ?? undefined);
    return new Response(res.body, { status: res.status, headers: res.headers });
  };
}

/** The checks' request (miners/net.ts `minerRequest`) over the agent: JSON, size cap, deadline. */
export async function agentMinerRequest(
  hub: AgentHub,
  url: string,
  opts: { method: 'GET' | 'POST'; body?: unknown; timeoutMs: number; maxBytes?: number },
): Promise<MinerResponse> {
  const started = performance.now();
  const maxBytes = opts.maxBytes ?? 256 * 1024;
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const { endpointId, req } = requestOf(url, {
    method: opts.method,
    headers: {
      accept: 'application/json',
      ...(payload ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload ? { body: payload } : {}),
  });
  try {
    const res = await hub.request(endpointId, req, signal);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new MinerNetError('too_large', 'The response was too large.');
      }
      chunks.push(value);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, json, latencyMs: Math.round(performance.now() - started) };
  } catch (e) {
    if (signal.aborted) {
      throw new MinerNetError('timeout', `No answer within ${String(opts.timeoutMs / 1000)} s.`);
    }
    throw e;
  }
}
