import { describe, expect, it } from 'vitest';
import { EnvError, parseEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  WEB_ORIGIN: 'http://localhost:3000',
  SUPABASE_URL: 'https://abc.supabase.co',
  NACRE_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv(valid);
    expect(env.NODE_ENV).toBe('development');
    expect(env.API_PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
  });

  it('allows a Stripe mock base URL only outside production', () => {
    const mock = { ...valid, STRIPE_API_BASE: 'http://127.0.0.1:12111' };
    expect(parseEnv(mock).STRIPE_API_BASE).toBe('http://127.0.0.1:12111');
    expect(() => parseEnv({ ...mock, NODE_ENV: 'production' })).toThrow(/STRIPE_API_BASE/);
  });

  it('defaults the Redis timeouts and accepts longer ones for a distant Redis', () => {
    const env = parseEnv(valid);
    expect(env.REDIS_CONNECT_TIMEOUT_MS).toBe(5_000);
    expect(env.REDIS_COMMAND_TIMEOUT_MS).toBe(2_000);
    const far = parseEnv({
      ...valid,
      REDIS_CONNECT_TIMEOUT_MS: '15000',
      REDIS_COMMAND_TIMEOUT_MS: '8000',
    });
    expect(far.REDIS_CONNECT_TIMEOUT_MS).toBe(15_000);
    expect(far.REDIS_COMMAND_TIMEOUT_MS).toBe(8_000);
    expect(() => parseEnv({ ...valid, REDIS_COMMAND_TIMEOUT_MS: '0' })).toThrow(
      /REDIS_COMMAND_TIMEOUT_MS/,
    );
  });

  it("defaults the database timeouts to Prisma's and accepts longer ones", () => {
    const env = parseEnv(valid);
    expect(env.DB_CONNECT_TIMEOUT_MS).toBe(5_000);
    expect(env.DB_TX_MAX_WAIT_MS).toBe(2_000);
    expect(env.DB_TX_TIMEOUT_MS).toBe(5_000);
    const far = parseEnv({ ...valid, DB_TX_MAX_WAIT_MS: '10000', DB_TX_TIMEOUT_MS: '20000' });
    expect(far.DB_TX_MAX_WAIT_MS).toBe(10_000);
    expect(far.DB_TX_TIMEOUT_MS).toBe(20_000);
    expect(() => parseEnv({ ...valid, DB_TX_MAX_WAIT_MS: '-1' })).toThrow(/DB_TX_MAX_WAIT_MS/);
  });

  it('treats blank values as unset, as .env.example ships them', () => {
    const env = parseEnv({
      ...valid,
      STRIPE_SECRET_KEY: '',
      PEARL_RPC_URL: '',
      SENTRY_DSN: '  ',
      OTEL_EXPORTER_OTLP_ENDPOINT: '',
      MINER_SHARE_BPS: '',
      API_PORT: '',
    });
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.PEARL_RPC_URL).toBeUndefined();
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    // A blank number takes its default rather than being coerced to 0.
    expect(env.MINER_SHARE_BPS).toBe(1_000);
    expect(env.API_PORT).toBe(4000);
  });

  it('still rejects a blank required variable, naming it', () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('coerces the port', () => {
    expect(parseEnv({ ...valid, API_PORT: '8080' }).API_PORT).toBe(8080);
  });

  it("listens on the host's PORT unless API_PORT is set", () => {
    expect(parseEnv({ ...valid, PORT: '8080' }).API_PORT).toBe(8080);
    expect(parseEnv({ ...valid, PORT: '8080', API_PORT: '4001' }).API_PORT).toBe(4001);
  });

  it('rejects missing and malformed variables, naming them', () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({ ...valid, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
    expect(() => parseEnv({ ...valid, API_PORT: '70000' })).toThrow(/API_PORT/);
    expect(() => parseEnv({ ...valid, SUPABASE_URL: 'ftp://x' })).toThrow(/SUPABASE_URL/);
    expect(() => parseEnv({ ...valid, NACRE_MASTER_KEY: 'c2hvcnQ=' })).toThrow(/NACRE_MASTER_KEY/);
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
