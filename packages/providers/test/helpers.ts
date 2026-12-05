import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UpstreamError } from '../src/types.js';

export const fixture = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/${path}`, import.meta.url)), 'utf8');

export interface Captured {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** Stream text in small pieces; errors when `signal` aborts, like a real fetch body. */
export function streamOf(
  text: string,
  opts: { hangAfter?: boolean; onCancel?: () => void; signal?: AbortSignal } = {},
): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    start(c) {
      opts.signal?.addEventListener(
        'abort',
        () => {
          opts.onCancel?.();
          c.error(opts.signal?.reason);
        },
        { once: true },
      );
    },
    pull(c) {
      if (i >= bytes.length) {
        if (!opts.hangAfter) c.close();
        return opts.hangAfter ? new Promise(() => undefined) : undefined;
      }
      c.enqueue(bytes.slice(i, i + 23));
      i += 23;
      return undefined;
    },
    cancel() {
      opts.onCancel?.();
    },
  });
}

/** A fetch stand-in that records requests (works for both plain fetch and SDK calls). */
export function fakeFetch(
  respond: (signal: AbortSignal, req: Captured) => Response | Promise<Response>,
  captured: Captured[] = [],
) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const raw =
      init?.body !== undefined && typeof init.body === 'string'
        ? init.body
        : await req.clone().text();
    const rec: Captured = {
      url: req.url,
      method: req.method,
      headers: new Headers(init?.headers ?? req.headers),
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
    };
    captured.push(rec);
    const signal = init?.signal ?? req.signal;
    if (signal.aborted) throw signal.reason as Error;
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          reject(signal.reason as Error);
        },
        { once: true },
      );
      Promise.resolve(respond(signal, rec)).then(resolve, reject);
    });
  }) as typeof fetch;
}

export const hang = () => new Promise<Response>(() => undefined);
export const json = (body: string, status = 200): Response =>
  new Response(body, {
    status,
    headers: { 'content-type': 'application/json', 'request-id': 'req_test' },
  });
export const sse = (body: ReadableStream<Uint8Array>): Response =>
  new Response(body, { headers: { 'content-type': 'text/event-stream' } });

export async function failure(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof UpstreamError) return e.error;
    throw e;
  }
  throw new Error('expected an UpstreamError');
}

export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}
