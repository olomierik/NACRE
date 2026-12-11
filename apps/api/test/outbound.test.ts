import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createGuardedDispatcher, installOutboundGuard } from '../src/services/outbound.js';

let server: Server;
let port: number;
let original: Dispatcher;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  original = getGlobalDispatcher();
});

afterEach(() => {
  setGlobalDispatcher(original);
});

afterAll(async () => {
  await new Promise<void>((resolve) =>
    server.close(() => {
      resolve();
    }),
  );
});

async function errorOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'no error';
  } catch (err) {
    const e = err as Error & { cause?: Error };
    return `${e.message} ${e.cause?.message ?? ''}`;
  }
}

describe('outbound guard', () => {
  it('refuses IP-literal private hosts', async () => {
    const d = createGuardedDispatcher({ allowPrivate: false });
    const msg = await errorOf(
      d.request({ origin: `http://127.0.0.1:${String(port)}`, path: '/', method: 'GET' }),
    );
    expect(msg).toMatch(/not a public address/);
  });

  it('refuses hostnames that resolve to private addresses', async () => {
    const d = createGuardedDispatcher({ allowPrivate: false });
    const msg = await errorOf(
      d.request({ origin: `http://localhost:${String(port)}`, path: '/', method: 'GET' }),
    );
    expect(msg).toMatch(/private address/);
  });

  it('allows private addresses when explicitly enabled (local development)', async () => {
    const d = createGuardedDispatcher({ allowPrivate: true });
    const res = await d.request({
      origin: `http://localhost:${String(port)}`,
      path: '/',
      method: 'GET',
    });
    expect(res.statusCode).toBe(200);
    expect(await res.body.json()).toEqual({ ok: true });
  });

  it('applies to the global fetch once installed', async () => {
    const before = await fetch(`http://127.0.0.1:${String(port)}/`);
    expect(before.status).toBe(200);

    installOutboundGuard({ allowPrivate: false });
    const msg = await errorOf(fetch(`http://127.0.0.1:${String(port)}/`));
    expect(msg).toMatch(/not a public address/);
    const msg2 = await errorOf(fetch('http://169.254.169.254/latest/meta-data/'));
    expect(msg2).toMatch(/not a public address/);
  });
});
