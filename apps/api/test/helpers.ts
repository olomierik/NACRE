import { apiErrorBodySchema, type ApiErrorBody } from '@nacre/shared';
import { parseEnv, type Env } from '../src/config/env.js';

export function testEnv(overrides: Partial<Record<keyof Env, string>> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://nacre:nacre@localhost:5432/nacre_test',
    REDIS_URL: 'redis://localhost:6379/1',
    WEB_ORIGIN: 'http://localhost:3000',
    ...overrides,
  });
}

/** Parse a response body as an OpenAI-shaped error (fails the test if it isn't one). */
export function errorOf(res: { body: string }): ApiErrorBody['error'] {
  return apiErrorBodySchema.parse(JSON.parse(res.body)).error;
}
