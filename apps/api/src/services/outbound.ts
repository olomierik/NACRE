/**
 * Process-wide SSRF guard for `fetch`.
 *
 * The hosted facilitator router calls URLs that project admins enter in the dashboard
 * (through x402's HTTPFacilitatorClient, which uses the global `fetch` and accepts no
 * custom fetch). Those URLs are checked when saved, but a hostname can later resolve
 * somewhere internal. This installs a global undici dispatcher whose connector refuses
 * private, loopback, link-local and metadata addresses, both for IP-literal hosts and for
 * every address a hostname resolves to, at connect time.
 *
 * Install it once at startup in the API process (not in tests that talk to local mocks).
 */
import { isIP } from 'node:net';

import { Agent, buildConnector, setGlobalDispatcher, type Dispatcher } from 'undici';

import { guardedLookup, isPublicAddress, UnsafeUrlError } from './safe-http.js';

export interface OutboundGuardOptions {
  /** Allow private addresses (local development only). */
  allowPrivate: boolean;
  /** Connect timeout in ms (default 10 s). */
  connectTimeoutMs?: number;
}

/** A dispatcher that refuses to connect to non-public addresses. */
export function createGuardedDispatcher(opts: OutboundGuardOptions): Dispatcher {
  const base = buildConnector({
    lookup: guardedLookup(opts.allowPrivate),
    timeout: opts.connectTimeoutMs ?? 10_000,
  });
  const connect: buildConnector.connector = (options, callback) => {
    const host = options.hostname.replace(/^\[|\]$/g, '');
    // net.connect skips DNS lookup for IP literals, so check those here.
    if (!opts.allowPrivate && isIP(host) !== 0 && !isPublicAddress(host)) {
      callback(new UnsafeUrlError(`${host} is not a public address`), null);
      return;
    }
    base(options, callback);
  };
  return new Agent({ connect });
}

/** Routes every global `fetch` in this process through the guarded dispatcher. */
export function installOutboundGuard(opts: OutboundGuardOptions): void {
  setGlobalDispatcher(createGuardedDispatcher(opts));
}
