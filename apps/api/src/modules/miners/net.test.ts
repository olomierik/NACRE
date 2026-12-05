import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { isPublicIp, minerRequest, MinerNetError, parseEndpointUrl } from './net.js';

describe('SSRF guard', () => {
  it('refuses private, loopback, link-local and reserved addresses', () => {
    for (const ip of [
      '10.1.2.3',
      '127.0.0.1',
      '169.254.169.254', // cloud metadata
      '172.16.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      'not-an-ip',
    ]) {
      expect(isPublicIp(ip), ip).toBe(false);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isPublicIp(ip), ip).toBe(true);
    }
  });

  it('normalises endpoint URLs and rejects unsafe ones', () => {
    expect(parseEndpointUrl('https://gpu.example.com/', { allowPrivate: false })).toEqual({
      root: 'https://gpu.example.com',
      baseUrl: 'https://gpu.example.com/v1',
    });
    expect(
      parseEndpointUrl('https://gpu.example.com/miner/v1', { allowPrivate: false }).baseUrl,
    ).toBe('https://gpu.example.com/miner/v1');
    const bad = (u: string) => () => parseEndpointUrl(u, { allowPrivate: false });
    expect(bad('http://gpu.example.com')).toThrow(/https/);
    expect(bad('https://user:pw@gpu.example.com')).toThrow(/credentials/);
    expect(bad('https://gpu.example.com/?x=1')).toThrow(/query/);
    expect(bad('https://127.0.0.1')).toThrow(/private/);
    expect(bad('https://[::1]:8000')).toThrow(/private/);
    expect(bad('https://localhost:8000')).toThrow(/private/);
    expect(bad('not a url')).toThrow(/full URL/);
    expect(parseEndpointUrl('http://127.0.0.1:8000', { allowPrivate: true }).baseUrl).toBe(
      'http://127.0.0.1:8000/v1',
    );
  });

  it('blocks a hostname that resolves to a private address at connect time', async () => {
    const server = createServer((_req, res) => res.end('{}'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      // "localhost" passes URL parsing in dev mode but must still fail the DNS guard.
      await expect(
        minerRequest({
          url: `http://localhost:${String(port)}/v1/models`,
          timeoutMs: 2_000,
          allowPrivate: false,
        }),
      ).rejects.toMatchObject({ code: 'blocked_address' });
      const ok = await minerRequest({
        url: `http://127.0.0.1:${String(port)}/x`,
        timeoutMs: 2_000,
        allowPrivate: true,
      });
      expect(ok.status).toBe(200);
    } finally {
      server.close();
    }
  });

  it('never follows redirects and enforces timeouts and size limits', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/' });
        res.end();
      } else if (req.url === '/big') {
        res.end('x'.repeat(4096));
      } // '/slow' never answers
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      const req = (path: string, extra = {}) =>
        minerRequest({ url: base + path, timeoutMs: 300, allowPrivate: true, ...extra });
      await expect(req('/redirect')).rejects.toMatchObject({ code: 'redirect' });
      await expect(req('/slow')).rejects.toMatchObject({ code: 'timeout' });
      await expect(req('/big', { maxBytes: 1000 })).rejects.toBeInstanceOf(MinerNetError);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
