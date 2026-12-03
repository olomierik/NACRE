import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createPearlRpc, PearlRpcError, RpcCode } from './rpc.js';

let server: Server | null = null;

async function fake(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void) {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      handler(req, Buffer.concat(chunks).toString(), res);
    });
  });
  const s = server;
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`;
}
afterEach(() => {
  server?.close();
  server = null;
});

const json = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

describe('pearld RPC client', () => {
  it('sends basic auth and JSON-RPC 1.0, and returns the result', async () => {
    let seen: { auth?: string | undefined; body?: { method: string; params: unknown[] } } = {};
    const url = await fake((req, body, res) => {
      seen = { auth: req.headers.authorization, body: JSON.parse(body) as never };
      json(res, { result: 1234, error: null, id: 1 });
    });
    const rpc = createPearlRpc({ url, user: 'u', pass: 'p' });
    expect(await rpc.call<number>('getblockcount')).toBe(1234);
    expect(seen.auth).toBe(`Basic ${Buffer.from('u:p').toString('base64')}`);
    expect(seen.body).toMatchObject({ method: 'getblockcount', params: [] });
    rpc.close();
  });

  it('maps node errors to PearlRpcError with the btcd code', async () => {
    const url = await fake((_req, _body, res) => {
      json(res, { result: null, error: { code: -26, message: 'rejected: insufficient fee' } });
    });
    const rpc = createPearlRpc({ url, user: 'u', pass: 'p' });
    const err = await rpc.call('sendrawtransaction', ['00']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PearlRpcError);
    expect(err).toMatchObject({ code: RpcCode.VerifyRejected, method: 'sendrawtransaction' });
    rpc.close();
  });

  it('retries transport failures for reads, never for broadcasts', async () => {
    let calls = 0;
    const url = await fake((req, body, res) => {
      calls++;
      const { method } = JSON.parse(body) as { method: string };
      if (calls < 3 && method === 'getblockcount') {
        req.socket.destroy(); // connection dropped
        return;
      }
      if (method === 'sendrawtransaction') {
        req.socket.destroy();
        return;
      }
      json(res, { result: 7, error: null });
    });
    const rpc = createPearlRpc({ url, user: 'u', pass: 'p', retries: 2 });
    expect(await rpc.call('getblockcount')).toBe(7);
    expect(calls).toBe(3);
    calls = 0;
    const err = await rpc.call('sendrawtransaction', ['00']).catch((e: unknown) => e);
    expect(err).toMatchObject({ isTransport: true });
    expect(calls).toBe(1);
    rpc.close();
  });

  it('times out, and reports a 401 without echoing the body', async () => {
    const slow = await fake(() => {
      /* never answers */
    });
    const rpc = createPearlRpc({ url: slow, user: 'u', pass: 'p', timeoutMs: 100, retries: 0 });
    await expect(rpc.call('getblockcount')).rejects.toThrow(/timed out/);
    rpc.close();
    server?.close();

    const denied = await fake((_req, _body, res) => {
      res.writeHead(401, { 'content-type': 'text/html' });
      res.end('<html>secret page</html>');
    });
    const rpc2 = createPearlRpc({ url: denied, user: 'u', pass: 'wrong', retries: 0 });
    const err = await rpc2.call('getblockcount').catch((e: unknown) => e);
    expect(err).toMatchObject({ message: 'pearld HTTP 401', code: null });
    rpc2.close();
  });
});
