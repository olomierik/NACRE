import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../src/lib/errors.js';
import { buildTestApp, errorOf } from './helpers.js';

let app: FastifyInstance;

beforeAll(async () => {
  ({ app } = await buildTestApp());
  // Test-only routes exercising the error handler.
  app.get('/__test/app-error', () => {
    throw new AppError(402, 'insufficient_quota', 'Out of credits', { code: 'insufficient_quota' });
  });
  app.get('/__test/boom', () => {
    throw new Error('secret internal detail');
  });
  app.post('/__test/zod', (req) => z.object({ model: z.string() }).parse(req.body));
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('GET /health', () => {
  it('returns ok with a request id header', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
    expect(res.headers['x-request-id']).toMatch(/^req_[0-9a-f]{32}$/);
  });

  it('ignores client-supplied request ids', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'attacker-chosen' },
    });
    expect(res.headers['x-request-id']).not.toBe('attacker-chosen');
  });
});

describe('GET /health/ready', () => {
  it('reports ready when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready' });
  });
});

describe('error handling (OpenAI error shape)', () => {
  it('404 for unknown routes', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/nope?x=1' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: {
        message: 'Invalid URL (POST /v1/nope)',
        type: 'not_found_error',
        param: null,
        code: null,
      },
    });
  });

  it('renders AppError as-is', async () => {
    const res = await app.inject({ method: 'GET', url: '/__test/app-error' });
    expect(res.statusCode).toBe(402);
    expect(res.json()).toEqual({
      error: {
        message: 'Out of credits',
        type: 'insufficient_quota',
        param: null,
        code: 'insufficient_quota',
      },
    });
  });

  it('hides unexpected error details behind a generic 500', async () => {
    const res = await app.inject({ method: 'GET', url: '/__test/boom' });
    expect(res.statusCode).toBe(500);
    expect(errorOf(res)).toMatchObject({ type: 'api_error', message: 'Internal server error' });
    expect(res.body).not.toContain('secret internal detail');
  });

  it('maps Zod errors to 400 with the offending param', async () => {
    const res = await app.inject({ method: 'POST', url: '/__test/zod', payload: { model: 1 } });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toMatchObject({ type: 'invalid_request_error', param: 'model' });
  });

  it('maps malformed JSON to 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/__test/zod',
      headers: { 'content-type': 'application/json' },
      payload: '{"model":',
    });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res).type).toBe('invalid_request_error');
  });
});
