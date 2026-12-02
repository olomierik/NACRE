import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const SECRETS = [
  'sk-probe-PROVIDER-KEY-123456',
  'nk_live_PROBEPROBEPROBE1234',
  'PROBE-SECRET-PROMPT',
];

/** One local server playing upstream provider, Sentry ingest and OTLP collector. */
const received: { path: string; body: string }[] = [];
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let raw = Buffer.concat(chunks);
      if (req.headers['content-encoding'] === 'gzip') raw = gunzipSync(raw);
      received.push({ path: req.url ?? '', body: raw.toString('latin1') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
  server.close();
});

describe('observability exports', () => {
  it('send traces and error events, with no keys, tokens or prompts in them', async () => {
    await run('node', ['--import', 'tsx', 'test/fixtures/observability-probe.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PROBE_UPSTREAM: `${base}/upstream`,
        SENTRY_DSN: `${base.replace('http://', 'http://publickey@')}/42`,
        OTEL_EXPORTER_OTLP_ENDPOINT: `${base}/otlp`,
        OTEL_SERVICE_NAME: 'nacre-api-test',
      },
      timeout: 30_000,
    });
    const sentry = received.filter((r) => r.path.includes('/api/42/'));
    const otlp = received.filter((r) => r.path.startsWith('/otlp/v1/traces'));
    // Both pipelines actually delivered something...
    expect(sentry.length).toBeGreaterThan(0);
    expect(sentry.map((r) => r.body).join('')).toContain('req_probe');
    // The error message arrived with its secrets replaced, not dropped wholesale.
    expect(sentry.map((r) => r.body).join('')).toContain('upstream rejected key [redacted]');
    expect(otlp.length).toBeGreaterThan(0);
    expect(otlp.map((r) => r.body).join('')).toContain('nacre-api-test');
    // ...and none of it contains a secret.
    const exported = [...sentry, ...otlp].map((r) => r.body).join('\n');
    for (const s of SECRETS) expect(exported).not.toContain(s);
    expect(exported).not.toMatch(/authorization/i);
  });
});
