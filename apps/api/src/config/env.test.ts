import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:3000',
  SUPABASE_URL: 'https://abc.supabase.co',
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv(valid);
    expect(env.NODE_ENV).toBe('development');
    expect(env.API_PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('coerces the port', () => {
    expect(parseEnv({ ...valid, API_PORT: '8080' }).API_PORT).toBe(8080);
  });

  it('rejects missing and malformed variables, naming them', () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({ ...valid, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => parseEnv({ ...valid, API_PORT: '70000' })).toThrow(/API_PORT/);
    expect(() => parseEnv({ ...valid, SUPABASE_URL: 'ftp://x' })).toThrow(/SUPABASE_URL/);
  });

  it('never includes variable values in the error message', () => {
    const secret = 'postgresql://user:SUPERSECRET@host:5432/db?x=';
    try {
      parseEnv({ ...valid, DATABASE_URL: secret, REDIS_URL: 'not-a-url-SUPERSECRET' });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain('SUPERSECRET');
    }
  });
});
