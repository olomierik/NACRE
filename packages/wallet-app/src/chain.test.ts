import { describe, expect, it, vi } from 'vitest';
import { WalletApiError, createWalletFetch } from './chain.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn((url: string, init: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    return Promise.resolve(respond(call));
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe('wallet API client', () => {
  it('sends GETs and JSON POSTs without credentials', async () => {
    const f = fakeFetch(() => Response.json({ ok: true }));
    const wf = createWalletFetch({ baseUrl: 'https://api.example.com/', fetch: f.fn });
    expect(await wf('/wallet/tip')).toEqual({ ok: true });
    await wf('/wallet/utxos', { addresses: ['a'] });
    expect(f.calls[0]?.url).toBe('https://api.example.com/wallet/tip');
    expect(f.calls[0]?.init).toMatchObject({ method: 'GET', credentials: 'omit', body: null });
    expect(f.calls[1]?.init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: '{"addresses":["a"]}',
    });
    for (const c of f.calls) expect(JSON.stringify(c.init.headers)).not.toMatch(/authorization/i);
  });

  it('turns error answers into WalletApiError with the server message', async () => {
    const f = fakeFetch(() =>
      Response.json(
        { error: { message: 'Transaction rejected', code: 'tx_rejected' } },
        { status: 400 },
      ),
    );
    const err = await createWalletFetch({ baseUrl: 'https://x', fetch: f.fn })(
      '/wallet/broadcast',
      {},
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletApiError);
    expect(err).toMatchObject({
      message: 'Transaction rejected',
      status: 400,
      code: 'tx_rejected',
    });
    const plain = fakeFetch(() => new Response('oops', { status: 502 }));
    await expect(
      createWalletFetch({ baseUrl: 'https://x', fetch: plain.fn })('/wallet/tip'),
    ).rejects.toMatchObject({
      status: 502,
      code: null,
      message: 'The Erica CFO Labs server answered with an error (502).',
    });
  });

  it('reports network failures and timeouts plainly', async () => {
    const down = fakeFetch(() => Promise.reject(new TypeError('Network request failed')));
    await expect(
      createWalletFetch({ baseUrl: 'https://x', fetch: down.fn })('/wallet/tip'),
    ).rejects.toMatchObject({
      status: 0,
      message: 'Could not reach the Erica CFO Labs server. Check your connection.',
    });
    const slow = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    const wf = createWalletFetch({
      baseUrl: 'https://x',
      fetch: slow as unknown as typeof fetch,
      timeoutMs: 20,
    });
    await expect(wf('/wallet/tip')).rejects.toMatchObject({
      message: 'The Erica CFO Labs server took too long to answer.',
    });
  });
});
