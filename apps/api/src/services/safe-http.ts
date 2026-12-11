/**
 * Outbound HTTP to user-supplied URLs (webhooks) without SSRF exposure.
 *
 * - https only (http allowed only with allowPrivate, for local development)
 * - DNS is resolved inside the request's own `lookup`, and every resolved address must be
 *   public, so a hostname cannot pass validation and then connect somewhere internal
 *   (no DNS-rebinding window)
 * - no redirects, short timeout, response body read up to 4 KB
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';

import { isPublicAddress, UnsafeUrlError, validateOutboundUrl } from '@aetherpay/core';

export { isPublicAddress, UnsafeUrlError, validateOutboundUrl };

/**
 * A `dns.lookup` replacement that fails unless every address the hostname resolves to is
 * public. Used by webhook delivery and by the global fetch guard (outbound.ts).
 */
export function guardedLookup(allowPrivate: boolean): typeof dnsLookup {
  return ((hostname: string, options: object, cb: LookupCb) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
      if (err) {
        cb(err, '', 4);
        return;
      }
      const usable = allowPrivate ? addresses : addresses.filter((a) => isPublicAddress(a.address));
      if (usable.length === 0 || (!allowPrivate && usable.length !== addresses.length)) {
        cb(new UnsafeUrlError(`${hostname} resolves to a private address`), '', 4);
        return;
      }
      const all = (options as { all?: boolean }).all;
      if (all) (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
      else {
        const first = usable[0] as LookupAddress;
        cb(null, first.address, first.family);
      }
    });
  }) as unknown as typeof dnsLookup;
}

export interface PostResult {
  status: number;
  body: string;
}

export function safePost(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  opts: { allowPrivate: boolean; timeoutMs?: number },
): Promise<PostResult> {
  const url = validateOutboundUrl(rawUrl, opts.allowPrivate);
  const lib = url.protocol === 'https:' ? https : http;

  const lookup = guardedLookup(opts.allowPrivate);

  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body).toString() },
        lookup,
        timeout: opts.timeoutMs ?? 10_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          if (size < 4096) chunks.push(chunk);
          size += chunk.length;
          if (size > 64 * 1024) res.destroy();
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8').slice(0, 4096),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

type LookupCb = (err: Error | null, address: string, family: number) => void;
