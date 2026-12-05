import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashApiKey, isApiKeyFormat } from '../src/lib/api-keys.js';
import type { Db } from '../src/lib/db.js';
import { MAX_ACTIVE_KEYS } from '../src/modules/keys/routes.js';
import { bearer, buildTestApp, errorOf, resetDb, signToken } from './helpers.js';

let app: FastifyInstance;
let db: Db;
let logs: string[];
let token: string;
let userId: string;

beforeAll(async () => {
  ({ app, db, logs } = await buildTestApp({
    captureLogs: true,
    envOverrides: { LOG_LEVEL: 'trace' },
  }));
});
beforeEach(async () => {
  await resetDb(db);
  logs.length = 0;
  userId = randomUUID();
  token = await signToken({ sub: userId });
});
afterAll(async () => {
  await app.close();
});

const createKey = (name: unknown, t = token) =>
  app.inject({ method: 'POST', url: '/api/keys', headers: bearer(t), payload: { name } });
const listKeys = (t = token) => app.inject({ method: 'GET', url: '/api/keys', headers: bearer(t) });
const revokeKey = (id: string, t = token) =>
  app.inject({ method: 'DELETE', url: `/api/keys/${id}`, headers: bearer(t) });

interface KeyDto {
  id: string;
  name: string;
  prefix: string;
  revokedAt: string | null;
}

describe('POST /api/keys', () => {
  it('returns the secret exactly once and stores only its hash', async () => {
    const res = await createKey('  production  ');
    expect(res.statusCode).toBe(201);
    const body = res.json<{ data: KeyDto; secret: string }>();
    expect(isApiKeyFormat(body.secret)).toBe(true);
    expect(body.data).toMatchObject({ name: 'production', prefix: body.secret.slice(0, 12) });
    expect(body.data).not.toHaveProperty('hash');

    const row = await db.apiKey.findUniqueOrThrow({ where: { id: body.data.id } });
    expect(row.hash).toBe(hashApiKey(body.secret));
    expect(JSON.stringify(row)).not.toContain(body.secret);

    const list = await listKeys();
    expect(list.body).not.toContain(body.secret);
    expect(list.body).not.toContain(row.hash);
  });

  it('never writes the secret or the bearer token to logs or the audit trail', async () => {
    const res = await createKey('ci');
    const { secret } = res.json<{ secret: string }>();
    const allLogs = logs.join('\n');
    expect(allLogs.length).toBeGreaterThan(0);
    expect(allLogs).not.toContain(secret);
    expect(allLogs).not.toContain(token);

    const audits = await db.auditLog.findMany();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'api_key.create', actorUserId: userId });
    expect(JSON.stringify(audits)).not.toContain(secret);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['too long', 'x'.repeat(65)],
    ['not a string', 42],
  ])('rejects a %s name with 400', async (_label, name) => {
    const res = await createKey(name);
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toMatchObject({ type: 'invalid_request_error', param: 'name' });
  });

  it(`caps active keys at ${MAX_ACTIVE_KEYS}`, async () => {
    for (let i = 0; i < MAX_ACTIVE_KEYS; i++)
      expect((await createKey(`k${i}`)).statusCode).toBe(201);
    const res = await createKey('one too many');
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).code).toBe('key_limit_reached');
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/keys', payload: { name: 'x' } });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /api/keys', () => {
  it('lists only the caller account keys, newest first', async () => {
    await createKey('first');
    await createKey('second');
    await createKey('someone else', await signToken());
    const res = await listKeys();
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: KeyDto[] }>().data.map((k) => k.name)).toEqual(['second', 'first']);
  });
});

describe('DELETE /api/keys/:id', () => {
  it('revokes a key, idempotently, with one audit entry', async () => {
    const { data } = (await createKey('temp')).json<{ data: KeyDto }>();
    const first = await revokeKey(data.id);
    expect(first.statusCode).toBe(200);
    expect(first.json<{ data: KeyDto }>().data.revokedAt).not.toBeNull();
    const second = await revokeKey(data.id);
    expect(second.statusCode).toBe(200);
    expect(await db.auditLog.count({ where: { action: 'api_key.revoke' } })).toBe(1);
  });

  it("returns 404 for another account's key", async () => {
    const { data } = (await createKey('mine')).json<{ data: KeyDto }>();
    const res = await revokeKey(data.id, await signToken());
    expect(res.statusCode).toBe(404);
    const row = await db.apiKey.findUniqueOrThrow({ where: { id: data.id } });
    expect(row.revokedAt).toBeNull();
  });

  it('returns 400 for a malformed id', async () => {
    const res = await revokeKey('not-a-uuid');
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).param).toBe('id');
  });

  it('frees a slot under the active-key cap', async () => {
    const ids: string[] = [];
    for (let i = 0; i < MAX_ACTIVE_KEYS; i++) {
      ids.push((await createKey(`k${i}`)).json<{ data: KeyDto }>().data.id);
    }
    await revokeKey(ids[0] ?? '');
    expect((await createKey('replacement')).statusCode).toBe(201);
  });
});
