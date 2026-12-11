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
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
// IPv4-mapped IPv6 (::ffff:0:0/96) is handled in isPublicAddress: BlockList would also
// match every plain IPv4 address against that range.
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 6 && address.toLowerCase().startsWith('::ffff:')) {
    // IPv4-mapped IPv6: judge the embedded IPv4 address.
    const v4 = address.slice(7);
    return isIP(v4) === 4 ? !blocked.check(v4, 'ipv4') : false;
  }
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

/** Static checks done when a webhook URL is saved (DNS is checked again on every send). */
export function validateOutboundUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('Not a valid URL');
  }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    throw new UnsafeUrlError('Webhook URLs must use https');
  }
  if (url.username || url.password) throw new UnsafeUrlError('URLs must not contain credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
      throw new UnsafeUrlError('Webhook URLs must be publicly reachable');
    }
    if (isIP(host) && !isPublicAddress(host)) {
      throw new UnsafeUrlError('Webhook URLs must be publicly reachable');
    }
  }
  return url;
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

  const lookup: typeof dnsLookup = ((hostname: string, options: object, cb: LookupCb) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
      if (err) {
        cb(err, '', 4);
        return;
      }
      const usable = opts.allowPrivate
        ? addresses
        : addresses.filter((a) => isPublicAddress(a.address));
      if (usable.length === 0 || (!opts.allowPrivate && usable.length !== addresses.length)) {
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
