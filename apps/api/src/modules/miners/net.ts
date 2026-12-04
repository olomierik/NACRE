import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

/**
 * HTTP client for miner endpoints. Miners give us URLs we then call from inside our
 * network, so every call is guarded against SSRF:
 * - the hostname is resolved by our own `lookup`, which refuses private, loopback,
 *   link-local, CGNAT, multicast and other non-public addresses (checked at connect time,
 *   so DNS rebinding cannot swap in an internal address after validation);
 * - no redirects are followed, responses are size-capped, every call has a timeout.
 * `allowPrivate` exists only for local development and tests.
 */

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 127], // :: and ::1
  ['64:ff9b::', 96], // NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments (incl. Teredo)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** True for addresses on the public internet. */
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !BLOCKED.check(ip, 'ipv4');
  if (family !== 6) return false;
  const lower = ip.toLowerCase();
  // IPv4-mapped (::ffff:a.b.c.d): judge the embedded IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isPublicIp(mapped[1] as string);
  if (lower.startsWith('::ffff:')) return false;
  return !BLOCKED.check(ip, 'ipv6');
}

export type MinerNetErrorCode =
  'bad_url' | 'blocked_address' | 'dns' | 'timeout' | 'connection' | 'redirect' | 'too_large';

export class MinerNetError extends Error {
  constructor(
    readonly code: MinerNetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MinerNetError';
  }
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

export function guardedLookup(hostname: string, options: LookupOptions, callback: LookupCallback) {
  dnsLookup(hostname, { all: true, order: 'verbatim' }, (err, addresses) => {
    if (err) {
      callback(err, '');
      return;
    }
    const blocked = addresses.find((a) => !isPublicIp(a.address));
    if (blocked || addresses.length === 0) {
      const e: NodeJS.ErrnoException = new MinerNetError(
        'blocked_address',
        'This host resolves to a private or reserved address.',
      );
      callback(e, '');
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]?.address ?? '', addresses[0]?.family);
  });
}

/**
 * Checks and normalises a miner endpoint URL (the vLLM server root, e.g.
 * https://gpu.example.com). Returns the OpenAI-compatible base (…/v1) and the root.
 */
export function parseEndpointUrl(
  input: string,
  /** Development/tests only: allow http:// and private addresses. */
  opts: { allowPrivate: boolean },
): { root: string; baseUrl: string } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new MinerNetError('bad_url', 'Enter a full URL, like https://gpu.example.com.');
  }
  if (url.protocol !== 'https:' && !(opts.allowPrivate && url.protocol === 'http:')) {
    throw new MinerNetError('bad_url', 'The endpoint must use https://.');
  }
  if (url.username || url.password) {
    throw new MinerNetError(
      'bad_url',
      'Don’t put credentials in the URL; Erica CFO Labs sends the key.',
    );
  }
  if (url.search || url.hash) {
    throw new MinerNetError('bad_url', 'Remove the query string or fragment from the URL.');
  }
  const ip = url.hostname.replace(/^\[|\]$/g, '');
  if (!opts.allowPrivate) {
    if (url.hostname === 'localhost' || (isIP(ip) && !isPublicIp(ip))) {
      throw new MinerNetError('blocked_address', 'This address is private or reserved.');
    }
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  const root = `${url.protocol}//${url.host}${path}`;
  return { root, baseUrl: `${root}/v1` };
}

export interface MinerResponse {
  status: number;
  /** Parsed JSON body, or undefined when the body is not JSON. */
  json: unknown;
  latencyMs: number;
}

export interface MinerRequest {
  url: string;
  method?: 'GET' | 'POST';
  apiKey?: string;
  body?: unknown;
  timeoutMs: number;
  allowPrivate: boolean;
  /** Response size cap in bytes (default 256 KiB). */
  maxBytes?: number;
}

export function minerRequest(req: MinerRequest): Promise<MinerResponse> {
  const started = performance.now();
  const url = new URL(req.url);
  const lib = url.protocol === 'https:' ? https : http;
  const payload = req.body === undefined ? undefined : JSON.stringify(req.body);
  const maxBytes = req.maxBytes ?? 256 * 1024;
  return new Promise<MinerResponse>((resolve, reject) => {
    let settled = false;
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      r.destroy();
      reject(toNetError(e));
    };
    const r = lib.request(
      url,
      {
        method: req.method ?? 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': 'nacre-miner-check/1',
          ...(req.apiKey ? { authorization: `Bearer ${req.apiKey}` } : {}),
          ...(payload ? { 'content-type': 'application/json' } : {}),
        },
        ...(req.allowPrivate ? {} : { lookup: guardedLookup }),
        timeout: req.timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          fail(new MinerNetError('redirect', 'The endpoint answered with a redirect.'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) fail(new MinerNetError('too_large', 'The response was too large.'));
          else chunks.push(c);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = text ? JSON.parse(text) : undefined;
          } catch {
            json = undefined;
          }
          resolve({ status, json, latencyMs: Math.round(performance.now() - started) });
        });
        res.on('error', fail);
      },
    );
    // Overall deadline (the socket `timeout` only covers inactivity).
    const timeoutError = () =>
      new MinerNetError('timeout', `No answer within ${String(req.timeoutMs / 1000)} s.`);
    const deadline = setTimeout(() => {
      fail(timeoutError());
    }, req.timeoutMs);
    r.on('timeout', () => {
      fail(timeoutError());
    });
    r.on('error', fail);
    if (payload) r.write(payload);
    r.end();
  });
}

function toNetError(e: unknown): MinerNetError {
  if (e instanceof MinerNetError) return e;
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new MinerNetError('dns', 'The hostname could not be resolved.');
  }
  return new MinerNetError('connection', 'Could not connect to the endpoint.');
}
