import { CRYPTO_MARKETS, ROBINHOOD_STOCK_MARKETS } from '@aetherpay/core';
import { PriceSource } from '@aetherpay/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addAgent,
  call,
  createFixture,
  db,
  intent,
  resetDb,
  startApi,
  type RunningApi,
} from './helpers.js';

const NVDA = ROBINHOOD_STOCK_MARKETS.find((m) => m.symbol === 'NVDA');
const BTC = CRYPTO_MARKETS.find((m) => m.symbol === 'BTC');
if (!NVDA || !BTC) throw new Error('markets missing');

/** Fake Chainlink feeds: feed address → price (8 decimals) and age in seconds. */
const feeds = new Map<string, { priceE8: bigint; ageSec: number }>();
const pad = (n: bigint) => n.toString(16).padStart(64, '0');
const fakeRpc = ((_url: string, init?: RequestInit) => {
  const { params } = JSON.parse(init?.body as string) as { params: [{ to: string; data: string }] };
  const f = feeds.get(params[0].to.toLowerCase());
  if (!f) {
    return Promise.resolve(
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'no feed' } })),
    );
  }
  const updated = BigInt(Math.floor(Date.now() / 1000) - f.ageSec);
  const result =
    params[0].data === '0x313ce567'
      ? `0x${pad(8n)}`
      : `0x${pad(1n)}${pad(f.priceE8)}${pad(updated)}${pad(updated)}${pad(1n)}`;
  return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result })));
}) as typeof fetch;
const setPrice = (feed: string, usd: number, ageSec = 30) => {
  feeds.set(feed.toLowerCase(), { priceE8: BigInt(Math.round(usd * 1e8)), ageSec });
};

let api: RunningApi;
beforeAll(async () => {
  api = await startApi([], new PriceSource({ ttlMs: 0, fetchImpl: fakeRpc }));
});
afterAll(async () => {
  await api.close();
});
beforeEach(async () => {
  await resetDb();
  feeds.clear();
  setPrice(NVDA.feed, 100);
  setPrice(BTC.feed, 50_000);
});

const hour = 3_600_000;
async function vault(
  f: { projectId: string; agentId: string },
  kind: 'SPEND' | 'TRADE',
  rules: object,
  opts: { sealed?: boolean; cash?: bigint; sealedAt?: Date } = {},
) {
  const now = Date.now();
  return db().vault.create({
    data: {
      projectId: f.projectId,
      agentId: f.agentId,
      name: `${kind.toLowerCase()} vault`,
      kind,
      rules,
      startingCashMicros: opts.cash ?? 0n,
      ...(opts.sealed === false
        ? {}
        : {
            sealedAt: opts.sealedAt ?? new Date(now - 1000),
            sealedUntil: new Date(now + 24 * hour),
          }),
    },
  });
}

describe('spend vaults', () => {
  it('applies sealed limits and asks for approval above the threshold', async () => {
    const f = await createFixture();
    await vault(f, 'SPEND', { policy: { limits: { daily: '1' } }, approvalAbove: '0.5' });

    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.2))).json,
    ).toMatchObject({
      authorized: true,
    });
    const big = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.6));
    expect(big.json).toMatchObject({ authorized: false, code: 'APPROVAL_REQUIRED' });
    const approvalId = big.json.approvalId as string;
    expect(approvalId).toBeTruthy();

    // Asking again reuses the pending request.
    const again = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.6));
    expect(again.json.approvalId).toBe(approvalId);

    await db().paymentApproval.update({
      where: { id: approvalId },
      data: { status: 'APPROVED', decidedAt: new Date(), expiresAt: new Date(Date.now() + hour) },
    });
    const ok = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.6));
    expect(ok.json).toMatchObject({ authorized: true });
    const used = await db().paymentApproval.findUniqueOrThrow({ where: { id: approvalId } });
    expect(used).toMatchObject({ status: 'USED', paymentId: ok.json.authorizationId });

    // $0.80 reserved today: another $0.30 would pass $1.
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.3))).json,
    ).toMatchObject({
      authorized: false,
      code: 'DAILY_LIMIT',
    });
  });

  it('ignores draft vaults and counts totals from the seal', async () => {
    const f = await createFixture();
    await vault(f, 'SPEND', { policy: { limits: { perRequest: '0.01' } } }, { sealed: false });
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.5))).json,
    ).toMatchObject({
      authorized: true,
    });
    // The $0.50 above was before this vault's seal, so it does not count toward its total.
    const payment = await db().payment.findFirstOrThrow({ where: { agentId: f.agentId } });
    await vault(
      f,
      'SPEND',
      { policy: { limits: { total: '0.6' } } },
      { sealedAt: new Date(payment.createdAt.getTime() + 1) },
    );
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.5))).json,
    ).toMatchObject({
      authorized: true,
    });
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.2))).json,
    ).toMatchObject({
      authorized: false,
      code: 'TOTAL_LIMIT',
    });
  });
});

const tradeRules = {
  maxSessionLoss: '10',
  maxOrder: '50',
  maxExposure: '200',
  maxPriceAgeSec: 600,
};

describe('trade vaults', () => {
  it('lists markets and quotes prices', async () => {
    const f = await createFixture();
    const m = await call(api, 'GET', '/v1/agent/markets', f.agentKey);
    const symbols = (m.json.markets as Array<{ symbol: string }>).map((x) => x.symbol);
    expect(symbols).toEqual(expect.arrayContaining(['NVDA', 'TSLA', 'BTC', 'ETH', 'SOL', 'XRP']));
    const q = await call(api, 'GET', '/v1/agent/markets/btc/quote', f.agentKey);
    expect(q.json).toMatchObject({ symbol: 'BTC', priceUsd: '50000', source: 'chainlink' });
  });

  it('fills within the rules, refuses outside them and halts at the loss limit', async () => {
    const f = await createFixture();
    const v = await vault(f, 'TRADE', tradeRules, { cash: 1_000_000_000n });
    const path = `/v1/agent/vaults/${v.id}/orders`;

    const buy = await call(api, 'POST', path, f.agentKey, {
      side: 'buy',
      symbol: 'NVDA',
      amountUsd: '50',
      idempotencyKey: 'a1',
    });
    expect(buy.json).toMatchObject({
      status: 'filled',
      fill: { usd: '50', shares: '0.5', priceUsd: '100' },
    });
    const retry = await call(api, 'POST', path, f.agentKey, {
      side: 'buy',
      symbol: 'NVDA',
      amountUsd: '50',
      idempotencyKey: 'a1',
    });
    expect(retry.json.orderId).toBe(buy.json.orderId);

    const preview = await call(api, 'POST', `${path}/preview`, f.agentKey, {
      side: 'buy',
      symbol: 'BTC',
      amountUsd: '60',
    });
    expect(preview.json).toMatchObject({ status: 'preview', wouldFill: false, code: 'ORDER_SIZE' });

    // NVDA falls 30%: an open loss of $15 passes the $10 limit.
    setPrice(NVDA.feed, 70);
    const halted = await call(api, 'POST', path, f.agentKey, {
      side: 'buy',
      symbol: 'BTC',
      amountUsd: '10',
    });
    expect(halted.json).toMatchObject({ status: 'halted', code: 'SESSION_LOSS' });
    const after = await call(api, 'POST', path, f.agentKey, {
      side: 'buy',
      symbol: 'BTC',
      amountUsd: '10',
    });
    expect(after.json).toMatchObject({ status: 'refused', code: 'HALTED' });

    // Selling to exit stays open.
    const sell = await call(api, 'POST', path, f.agentKey, {
      side: 'sell',
      symbol: 'NVDA',
      all: true,
    });
    expect(sell.json).toMatchObject({ status: 'filled', fill: { usd: '35', realizedUsd: '-15' } });

    const status = await call(api, 'GET', `/v1/agent/vaults/${v.id}`, f.agentKey);
    expect(status.json).toMatchObject({
      kind: 'trade',
      phase: 'sealed',
      halted: true,
      cashUsd: '985',
      realizedUsd: '-15',
      positions: [],
    });
    const orders = await db().tradeOrder.findMany({ where: { vaultId: v.id } });
    expect(orders.map((o) => o.result).sort()).toEqual(['FILLED', 'FILLED', 'HALTED', 'REFUSED']);
  });

  it('refuses stale prices and keeps vaults private to their agent', async () => {
    const f = await createFixture();
    const v = await vault(f, 'TRADE', tradeRules, { cash: 100_000_000n });
    setPrice(BTC.feed, 50_000, 3_600);
    const stale = await call(api, 'POST', `/v1/agent/vaults/${v.id}/orders`, f.agentKey, {
      side: 'buy',
      symbol: 'BTC',
      amountUsd: '5',
    });
    expect(stale.json).toMatchObject({ status: 'refused', code: 'STALE_PRICE' });

    const other = await addAgent(f.projectId, 'other-bot');
    expect((await call(api, 'GET', `/v1/agent/vaults/${v.id}`, other.agentKey)).status).toBe(404);
    expect(
      (
        await call(api, 'POST', `/v1/agent/vaults/${v.id}/orders`, other.agentKey, {
          side: 'buy',
          symbol: 'BTC',
          amountUsd: '5',
        })
      ).status,
    ).toBe(404);
  });

  it('does not trade before the seal', async () => {
    const f = await createFixture();
    const v = await vault(f, 'TRADE', tradeRules, { sealed: false, cash: 100_000_000n });
    const r = await call(api, 'POST', `/v1/agent/vaults/${v.id}/orders`, f.agentKey, {
      side: 'buy',
      symbol: 'NVDA',
      amountUsd: '5',
    });
    expect(r.json).toMatchObject({ status: 'refused', code: 'VAULT_NOT_SEALED' });
  });
});
