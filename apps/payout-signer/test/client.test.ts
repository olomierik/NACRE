import { describe, expect, it } from 'vitest';
import { ApiCallError, createApiClient } from '../src/index.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn: typeof fetch = (url, init) => {
    calls.push({ url: url instanceof Request ? url.url : url.toString(), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no response queued');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fn, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const client = (f: ReturnType<typeof fakeFetch>) =>
  createApiClient({
    baseUrl: 'https://api.example/',
    token: 't'.repeat(40),
    fetch: f.fn,
    sleep: () => Promise.resolve(),
  });

describe('api client', () => {
  it('fetches the next batch with the token, or null when none waits', async () => {
    const f = fakeFetch([
      new Response(null, { status: 204 }),
      json({ data: { batchId: 'b', payload: 'p', signature: 's' } }),
    ]);
    const c = client(f);
    expect(await c.nextBatch()).toBeNull();
    expect(await c.nextBatch()).toEqual({ batchId: 'b', payload: 'p', signature: 's' });
    expect(f.calls[0]?.url).toBe('https://api.example/internal/payouts/next');
    expect(f.calls[0]?.init.headers).toEqual({ authorization: `Bearer ${'t'.repeat(40)}` });
    expect(f.calls[0]?.init.redirect).toBe('error');
  });

  it('reports, and reads utxos and the fee rate without sending the token', async () => {
    const f = fakeFetch([
      json({ data: { status: 'broadcast', txid: 'x' } }),
      json({ utxos: [{ txid: 'a', vout: 0 }] }),
      json({ normal: '3', fast: '5' }),
    ]);
    const c = client(f);
    expect(await c.report('b 1', { outcome: 'refused', code: 'c', message: 'm' })).toEqual({
      status: 'broadcast',
      txid: 'x',
    });
    expect(f.calls[0]?.url).toBe('https://api.example/internal/payouts/batches/b%201/report');
    expect(f.calls[0]?.init.body).toBe(
      JSON.stringify({ outcome: 'refused', code: 'c', message: 'm' }),
    );
    expect(await c.utxos(['addr'])).toEqual([{ txid: 'a', vout: 0 }]);
    expect(f.calls[1]?.init.headers).toEqual({ 'content-type': 'application/json' });
    expect(await c.feeRate()).toBe(3n);
    expect(f.calls[2]?.init.headers).toEqual({});
  });

  it('retries network errors, 5xx and 429, but not other 4xx', async () => {
    const ok = createApiClient({
      baseUrl: 'https://api.example',
      token: 't'.repeat(40),
      fetch: fakeFetch([new Error('reset'), json({}, 503), json({ normal: '1' })]).fn,
      sleep: () => Promise.resolve(),
    });
    expect(await ok.feeRate()).toBe(1n);

    const f = fakeFetch([json({ error: 'nope' }, 401)]);
    const err = await client(f)
      .nextBatch()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiCallError);
    expect((err as ApiCallError).status).toBe(401);
    expect((err as ApiCallError).retryable).toBe(false);
    expect(f.calls).toHaveLength(1);

    const busy = fakeFetch([json({}, 429), json({}, 429), json({}, 429)]);
    await expect(client(busy).nextBatch()).rejects.toMatchObject({ status: 429, retryable: true });
    expect(busy.calls).toHaveLength(3);

    const down = fakeFetch([new Error('a'), new Error('b'), new Error('c')]);
    await expect(client(down).feeRate()).rejects.toMatchObject({ status: null });
  });

  it('uses the global fetch and a real timer by default', async () => {
    const c = createApiClient({
      baseUrl: 'http://127.0.0.1:1',
      token: 't'.repeat(40),
      retries: 1,
      timeoutMs: 500,
    });
    await expect(c.feeRate()).rejects.toBeInstanceOf(ApiCallError);
  });
});
