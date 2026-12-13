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

let api: RunningApi;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.close();
});
beforeEach(async () => {
  await resetDb();
});

const hour = 3_600_000;
async function vault(
  f: { projectId: string; agentId: string },
  kind: 'SPEND',
  rules: object,
  opts: { sealed?: boolean; sealedAt?: Date } = {},
) {
  const now = Date.now();
  return db().vault.create({
    data: {
      projectId: f.projectId,
      agentId: f.agentId,
      name: `${kind.toLowerCase()} vault`,
      kind,
      rules,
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
