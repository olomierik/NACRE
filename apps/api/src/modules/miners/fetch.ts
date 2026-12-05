import { Agent, fetch as undiciFetch } from 'undici';
import { isIP } from 'node:net';
import type { AgentHub } from '../agents/hub.js';
import { agentFetch } from '../agents/transport.js';
import { guardedLookup, isPublicIp, MinerNetError } from './net.js';

/**
 * `fetch` for gateway calls to miner endpoints. Miner URLs are user input, so like the
 * health checks (net.ts) every connection resolves the host through `guardedLookup`
 * (public addresses only, checked at connect time against DNS rebinding) and redirects are
 * refused instead of followed. IP literals skip DNS, so they are checked directly (they were
 * also rejected at registration by `parseEndpointUrl`). `allowPrivate` is for dev/tests.
 * Endpoints behind the Nacre agent (agent://<id>/v1) go through the agent hub instead.
 */
export function createMinerFetch(opts: {
  allowPrivate: boolean;
  agents?: AgentHub | null;
}): typeof fetch {
  const dispatcher = new Agent(opts.allowPrivate ? {} : { connect: { lookup: guardedLookup } });
  const viaAgent = opts.agents ? agentFetch(opts.agents) : null;
  const minerFetch = async (input: string | URL | Request, init?: RequestInit) => {
    if (input instanceof Request) throw new TypeError('minerFetch takes a URL');
    const href = String(input);
    if (href.startsWith('agent://')) {
      if (!viaAgent) throw new MinerNetError('connection', 'Agent connections are not enabled.');
      return viaAgent(href, init);
    }
    if (!opts.allowPrivate) {
      // IP literals never reach the DNS lookup, so check them here.
      const host = new URL(input).hostname.replace(/^\[|\]$/g, '');
      if (isIP(host) !== 0 && !isPublicIp(host)) {
        throw new MinerNetError('blocked_address', 'This address is private or reserved.');
      }
    }
    // undici's own fetch, so the dispatcher matches its version (the global fetch's
    // bundled undici may differ). Its RequestInit is structurally the same.
    const res = await undiciFetch(input, {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher,
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      throw new MinerNetError('redirect', 'The miner endpoint answered with a redirect.');
    }
    return res as unknown as Response;
  };
  return minerFetch;
}
