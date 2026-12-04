import { describe, expect, it } from 'vitest';
import { createResendSender, EmailError } from './email.js';
import { renderPayoutAddressChanged, renderProviderKeyInvalid } from './notify.js';

const KEY = 're_test_secret_key_123456';
const message = { to: 'ada@example.com', subject: 'Hi', text: 'Body', idempotencyKey: 'k/1' };

function fakeFetch(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  // The sender always calls fetch(url: string, init); this narrower signature is enough.
  return { fn: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('createResendSender', () => {
  it('posts the message with auth, user agent and idempotency key', async () => {
    const f = fakeFetch([json(200, { id: 'e1' })]);
    await createResendSender({
      apiKey: KEY,
      from: 'Erica <no-reply@ericacfo.com>',
      fetch: f.fn,
    }).send(message);
    expect(f.calls).toHaveLength(1);
    const call = f.calls[0];
    if (!call) throw new Error('no call');
    expect(call.url).toBe('https://api.resend.com/emails');
    const headers = call.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(headers['user-agent']).toMatch(/\S/);
    expect(headers['idempotency-key']).toBe('k/1');
    expect(JSON.parse(call.init.body as string)).toEqual({
      from: 'Erica <no-reply@ericacfo.com>',
      to: 'ada@example.com',
      subject: 'Hi',
      text: 'Body',
    });
  });

  it('retries rate limits, 5xx and network errors with the same idempotency key', async () => {
    const f = fakeFetch([
      json(429, { name: 'rate_limit_exceeded' }),
      new TypeError('fetch failed'),
      json(200, { id: 'e1' }),
    ]);
    const waits: number[] = [];
    await createResendSender({
      apiKey: KEY,
      from: 'x',
      fetch: f.fn,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    }).send(message);
    expect(f.calls).toHaveLength(3);
    expect(
      new Set(f.calls.map((c) => (c.init.headers as Record<string, string>)['idempotency-key'])),
    ).toEqual(new Set(['k/1']));
    expect(waits).toEqual([500, 1000]);
  });

  it('does not retry quota or validation errors, and never puts the key in the error', async () => {
    for (const body of [{ name: 'daily_quota_exceeded' }, { name: 'validation_error' }]) {
      const f = fakeFetch([json(body.name.includes('quota') ? 429 : 403, body)]);
      const err = await createResendSender({
        apiKey: KEY,
        from: 'x',
        fetch: f.fn,
        sleep: () => Promise.resolve(),
      })
        .send(message)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(EmailError);
      expect((err as EmailError).retryable).toBe(false);
      expect((err as Error).message).not.toContain(KEY);
      expect(f.calls).toHaveLength(1);
    }
  });

  it('gives up after the last attempt', async () => {
    const f = fakeFetch([json(500, {}), json(503, {}), json(500, {})]);
    await expect(
      createResendSender({
        apiKey: KEY,
        from: 'x',
        fetch: f.fn,
        sleep: () => Promise.resolve(),
      }).send(message),
    ).rejects.toMatchObject({ status: 500, retryable: true });
    expect(f.calls).toHaveLength(3);
  });
});

describe('email templates', () => {
  const changedAt = new Date('2026-12-04T10:00:00Z');
  it('payout address change: old and new address, the hold, and a stable idempotency key', () => {
    const input = {
      email: 'ada@example.com',
      minerId: 'm1',
      displayName: 'Ada GPUs',
      from: 'prl1old',
      to: 'prl1new',
      changedAt,
      holdUntil: new Date('2026-12-06T10:00:00Z'),
    };
    const r = renderPayoutAddressChanged(input, 'https://ericacfo.com');
    expect(r.text).toContain('Old address: prl1old');
    expect(r.text).toContain('New address: prl1new');
    expect(r.text).toContain('2026-12-06 10:00 UTC');
    expect(r.text).toContain('https://ericacfo.com/dashboard/miner');
    expect(r.idempotencyKey).toBe(renderPayoutAddressChanged(input, 'x').idempotencyKey);
    const removed = renderPayoutAddressChanged({ ...input, to: null, holdUntil: null }, 'x');
    expect(removed.text).toContain('Payouts are paused');
  });

  it('rejected provider key: shows only the last 4 characters', () => {
    const r = renderProviderKeyInvalid(
      { email: 'a@b.c', accountId: 'a', credentialId: 'c', providerName: 'OpenAI', last4: 'wxyz' },
      'https://ericacfo.com',
    );
    expect(r.subject).toContain('OpenAI');
    expect(r.text).toContain('…wxyz');
    expect(r.text).toContain('https://ericacfo.com/dashboard/provider-keys');
  });
});
