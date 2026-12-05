import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db.js';
import {
  bearer,
  buildTestApp,
  enrollVerifiedFactor,
  errorOf,
  resetDb,
  signToken,
  TEST_ISSUER,
} from './helpers.js';

let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await buildTestApp());
});
beforeEach(async () => {
  await resetDb(db);
});
afterAll(async () => {
  await app.close();
});

const me = (headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: '/api/me', headers });

describe('access token verification', () => {
  it('rejects a missing token', async () => {
    const res = await me();
    expect(res.statusCode).toBe(401);
    expect(errorOf(res)).toMatchObject({ type: 'authentication_error', code: 'missing_session' });
  });

  it('rejects a non-bearer scheme and garbage tokens', async () => {
    expect((await me({ authorization: 'Basic abc' })).statusCode).toBe(401);
    const res = await me(bearer('not-a-jwt'));
    expect(res.statusCode).toBe(401);
    expect(errorOf(res).code).toBe('invalid_session');
  });

  it.each([
    ['wrong issuer', { issuer: 'https://evil.supabase.co/auth/v1' }],
    ['wrong audience', { audience: 'anon' }],
    ['wrong role', { role: 'service_role' }],
    ['anonymous user', { isAnonymous: true }],
    ['expired', { expiresIn: '-1m' }],
  ])('rejects a token with %s', async (_label, opts) => {
    const res = await me(bearer(await signToken(opts)));
    expect(res.statusCode).toBe(401);
  });

  it('rejects a token signed with a symmetric secret (algorithm confusion)', async () => {
    const hs = await new SignJWT({ email: 'x@example.com', role: 'authenticated', aal: 'aal2' })
      .setProtectedHeader({ alg: 'HS256', kid: 'test-key' })
      .setSubject(randomUUID())
      .setIssuer(TEST_ISSUER)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('x'.repeat(32)));
    expect((await me(bearer(hs))).statusCode).toBe(401);
  });

  it('rejects a token signed by an unknown key', async () => {
    const { generateKeyPair } = await import('jose');
    const { privateKey } = await generateKeyPair('ES256');
    const forged = await new SignJWT({ email: 'x@example.com', role: 'authenticated', aal: 'aal2' })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setSubject(randomUUID())
      .setIssuer(TEST_ISSUER)
      .setAudience('authenticated')
      .setExpirationTime('1h')
      .sign(privateKey);
    expect((await me(bearer(forged))).statusCode).toBe(401);
  });
});

describe('GET /api/me', () => {
  it('provisions the user and a personal account on first call', async () => {
    const sub = randomUUID();
    const res = await me(bearer(await signToken({ sub, email: 'Ada@Example.com' })));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      user: { id: sub, email: 'ada@example.com', role: 'developer' },
      account: { id: sub, name: 'Personal', status: 'active' },
      mfa: { enrolled: false, satisfied: true },
    });
    expect(await db.user.count()).toBe(1);
    expect(await db.account.count()).toBe(1);
  });

  it('is idempotent under concurrent first requests', async () => {
    const token = await signToken();
    const results = await Promise.all(Array.from({ length: 5 }, () => me(bearer(token))));
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(await db.account.count()).toBe(1);
  });

  it('reports a pending 2FA challenge without failing', async () => {
    const sub = randomUUID();
    await enrollVerifiedFactor(db, sub);
    const aal1 = await me(bearer(await signToken({ sub, aal: 'aal1' })));
    expect(aal1.json()).toMatchObject({ mfa: { enrolled: true, satisfied: false, aal: 'aal1' } });
    const aal2 = await me(bearer(await signToken({ sub, aal: 'aal2' })));
    expect(aal2.json()).toMatchObject({ mfa: { enrolled: true, satisfied: true, aal: 'aal2' } });
  });

  it('refuses suspended accounts', async () => {
    const sub = randomUUID();
    const token = await signToken({ sub });
    await me(bearer(token));
    await db.account.update({ where: { id: sub }, data: { status: 'suspended' } });
    const res = await me(bearer(token));
    expect(res.statusCode).toBe(403);
    expect(errorOf(res).code).toBe('account_suspended');
  });
});

describe('2FA enforcement on protected routes', () => {
  it('blocks an aal1 session when the user has 2FA enrolled', async () => {
    const sub = randomUUID();
    await enrollVerifiedFactor(db, sub);
    const res = await app.inject({
      method: 'GET',
      url: '/api/keys',
      headers: bearer(await signToken({ sub, aal: 'aal1' })),
    });
    expect(res.statusCode).toBe(403);
    expect(errorOf(res)).toMatchObject({ type: 'permission_error', code: 'mfa_required' });
  });

  it('allows aal2 sessions, and aal1 sessions for users without 2FA', async () => {
    const enrolled = randomUUID();
    await enrollVerifiedFactor(db, enrolled);
    const ok1 = await app.inject({
      method: 'GET',
      url: '/api/keys',
      headers: bearer(await signToken({ sub: enrolled, aal: 'aal2' })),
    });
    const ok2 = await app.inject({
      method: 'GET',
      url: '/api/keys',
      headers: bearer(await signToken({ aal: 'aal1' })),
    });
    expect(ok1.statusCode).toBe(200);
    expect(ok2.statusCode).toBe(200);
  });
});
