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

describe('authentication', () => {
  it('rejects missing, malformed, wrong-kind and revoked keys', async () => {
    const f = await createFixture();
    expect((await call(api, 'GET', '/v1/agent/me', undefined)).status).toBe(401);
    expect((await call(api, 'GET', '/v1/agent/me', 'nope')).status).toBe(401);
    const wrongKind = await call(api, 'GET', '/v1/agent/me', f.serverKey);
    expect(wrongKind.status).toBe(403);
    expect(wrongKind.json).toMatchObject({ error: { code: 'FORBIDDEN' } });
    await db().apiKey.updateMany({
      where: { agentId: f.agentId },
      data: { revokedAt: new Date() },
    });
    expect((await call(api, 'GET', '/v1/agent/me', f.agentKey)).status).toBe(401);
  });

  it('validates request bodies', async () => {
    const f = await createFixture();
    const r = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, { url: 'x' });
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });
});

describe('authorize', () => {
  it('authorizes within limits and denies over them, recording both', async () => {
    const f = await createFixture({ agentPolicy: { limits: { perRequest: '0.05' } } });
    const ok = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.01));
    expect(ok.json).toMatchObject({ authorized: true, amountUsd: '0.01' });
    const no = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.1));
    expect(no.json).toMatchObject({ authorized: false, code: 'PER_REQUEST_LIMIT' });
    const rows = await db().payment.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.status)).toEqual(['AUTHORIZED', 'DENIED']);
    expect(rows[0]?.amountMicros).toBe(10_000n);
    expect(rows[1]?.denyCode).toBe('PER_REQUEST_LIMIT');
  });

  it('never overspends under concurrent requests', async () => {
    const f = await createFixture({ agentPolicy: { limits: { daily: '1' } } });
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.1)),
      ),
    );
    const authorized = results.filter((r) => r.json.authorized === true);
    expect(authorized).toHaveLength(10);
    expect(results.filter((r) => r.json.code === 'DAILY_LIMIT')).toHaveLength(15);
  });

  it('enforces project-wide policies across agents', async () => {
    const f = await createFixture({ projectPolicy: { limits: { daily: '0.25' } } });
    const other = await addAgent(f.projectId, 'second-bot');
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.2))).json.authorized,
    ).toBe(true);
    const r = await call(api, 'POST', '/v1/agent/authorize', other.agentKey, intent(0.1));
    expect(r.json).toMatchObject({ authorized: false, code: 'DAILY_LIMIT' });
    expect(String(r.json.reason)).toContain('project policy');
  });

  it('applies allow/deny lists and fails closed on unknown assets with USD limits', async () => {
    const f = await createFixture({
      agentPolicy: { limits: { daily: '5' }, deny: { domains: ['*.evil.example'] } },
    });
    const denied = await call(
      api,
      'POST',
      '/v1/agent/authorize',
      f.agentKey,
      intent(0.01, { url: 'https://api.evil.example/x' }),
    );
    expect(denied.json).toMatchObject({ authorized: false, code: 'DOMAIN_DENIED' });
    const unknown = await call(
      api,
      'POST',
      '/v1/agent/authorize',
      f.agentKey,
      intent(0.01, { asset: '0x9999999999999999999999999999999999999999' }),
    );
    expect(unknown.json).toMatchObject({ authorized: false, code: 'ASSET_NOT_VALUED' });
  });

  it('returns the same authorization for a repeated idempotency key', async () => {
    const f = await createFixture({ agentPolicy: { limits: { daily: '1' } } });
    const body = intent(0.5, { idempotencyKey: 'retry-key-0001' });
    const [a, b] = await Promise.all([
      call(api, 'POST', '/v1/agent/authorize', f.agentKey, body),
      call(api, 'POST', '/v1/agent/authorize', f.agentKey, body),
    ]);
    expect(a.json.authorizationId).toBeDefined();
    expect(b.json.authorizationId).toBe(a.json.authorizationId);
    expect(await db().payment.count()).toBe(1);
  });

  it('refuses paused agents', async () => {
    const f = await createFixture();
    await db().agent.update({
      where: { id: f.agentId },
      data: { status: 'PAUSED', pausedReason: 'runaway loop' },
    });
    const r = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.01));
    expect(r.json).toMatchObject({ authorized: false, code: 'AGENT_PAUSED' });
    expect(String(r.json.reason)).toContain('runaway loop');
  });

  it('enforces rate limits', async () => {
    const f = await createFixture({
      agentPolicy: { rateLimit: { maxRequests: 2, windowSeconds: 60 } },
    });
    for (let i = 0; i < 2; i++) {
      expect(
        (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.01))).json.authorized,
      ).toBe(true);
    }
    const r = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.01));
    expect(r.json).toMatchObject({ authorized: false, code: 'RATE_LIMIT' });
  });
});

describe('complete', () => {
  it('settles, is idempotent, rejects conflicting reports, and failures release budget', async () => {
    const f = await createFixture({ agentPolicy: { limits: { daily: '0.5' } } });
    const a = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.4));
    const id = String(a.json.authorizationId);
    const settled = { status: 'settled', transaction: `0x${'ab'.repeat(32)}`, payer: '0xabc' };
    expect(
      (await call(api, 'POST', `/v1/agent/payments/${id}/complete`, f.agentKey, settled)).status,
    ).toBe(200);
    expect(
      (await call(api, 'POST', `/v1/agent/payments/${id}/complete`, f.agentKey, settled)).status,
    ).toBe(200);
    const conflict = await call(api, 'POST', `/v1/agent/payments/${id}/complete`, f.agentKey, {
      status: 'failed',
    });
    expect(conflict.status).toBe(409);
    expect((await db().payment.findUniqueOrThrow({ where: { id } })).status).toBe('SETTLED');

    // Budget is used; a failed payment gives its reservation back.
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.2))).json.code,
    ).toBe('DAILY_LIMIT');
    const b = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.1));
    await call(
      api,
      'POST',
      `/v1/agent/payments/${String(b.json.authorizationId)}/complete`,
      f.agentKey,
      {
        status: 'failed',
        errorReason: 'server returned 500',
      },
    );
    expect(
      (await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.1))).json.authorized,
    ).toBe(true);
  });

  it("cannot report another agent's payment", async () => {
    const f = await createFixture();
    const other = await addAgent(f.projectId, 'other');
    const a = await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.01));
    const r = await call(
      api,
      'POST',
      `/v1/agent/payments/${String(a.json.authorizationId)}/complete`,
      other.agentKey,
      { status: 'settled' },
    );
    expect(r.status).toBe(404);
  });
});

describe('me', () => {
  it('reports spend and the tightest remaining budget', async () => {
    const f = await createFixture({
      projectPolicy: { limits: { monthly: '100' } },
      agentPolicy: { limits: { daily: '2' } },
    });
    await call(api, 'POST', '/v1/agent/authorize', f.agentKey, intent(0.5));
    const me = await call(api, 'GET', '/v1/agent/me', f.agentKey);
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({
      agent: { id: f.agentId, status: 'active' },
      projectId: f.projectId,
      remainingUsd: '1.5',
    });
    expect((me.json.spentUsd as Record<string, string>).daily).toBe('0.5');
    expect(me.json.policies).toHaveLength(2);
  });
});
