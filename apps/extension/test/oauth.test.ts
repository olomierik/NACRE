import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiError, scoreLine, SkillsApi, type SkillSummary } from '../src/lib/api.js';
import { base64url, pkceChallenge, signIn } from '../src/lib/oauth.js';

const API = 'https://api.test';
const REDIRECT = 'https://abcdefgh.chromiumapp.org/oauth';

const body = (init: RequestInit | undefined): string =>
  typeof init?.body === 'string' ? init.body : '';
const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A fake authorization server that checks what the extension sends. */
function server() {
  const seen: { registrations: number; challenge?: string; tokenBody?: URLSearchParams } = {
    registrations: 0,
  };
  const f: typeof fetch = (input, init) => {
    const url = urlOf(input);
    if (url === `${API}/.well-known/oauth-authorization-server`)
      return Promise.resolve(
        jsonResponse({
          issuer: API,
          authorization_endpoint: 'https://site.test/oauth/authorize',
          token_endpoint: `${API}/oauth/token`,
          registration_endpoint: `${API}/oauth/register`,
        }),
      );
    if (url === `${API}/oauth/register`) {
      seen.registrations++;
      const reg = JSON.parse(body(init)) as { redirect_uris: string[] };
      expect(reg.redirect_uris).toEqual([REDIRECT]);
      return Promise.resolve(jsonResponse({ client_id: 'pxc_1' }, 201));
    }
    if (url === `${API}/oauth/token`) {
      seen.tokenBody = new URLSearchParams(body(init));
      const verifier = seen.tokenBody.get('code_verifier') ?? '';
      const expected = createHash('sha256').update(verifier).digest('base64url');
      if (expected !== seen.challenge || seen.tokenBody.get('code') !== 'pxa_code')
        return Promise.resolve(jsonResponse({ error: 'invalid_grant' }, 400));
      return Promise.resolve(jsonResponse({ access_token: 'ap_ak_token', token_type: 'Bearer' }));
    }
    return Promise.resolve(jsonResponse({}, 404));
  };
  return { f, seen };
}

function deps(f: typeof fetch, seen: { challenge?: string }, answer: (u: URL) => string) {
  const clients = new Map<string, string>();
  return {
    fetch: f,
    redirectUri: REDIRECT,
    launch: (url: string) => {
      const u = new URL(url);
      seen.challenge = u.searchParams.get('code_challenge') ?? '';
      expect(u.searchParams.get('code_challenge_method')).toBe('S256');
      expect(u.searchParams.get('client_id')).toBe('pxc_1');
      expect(u.searchParams.get('resource')).toBe(`${API}/mcp/skills`);
      return Promise.resolve(answer(u));
    },
    loadClientId: (k: string) => Promise.resolve(clients.get(k) ?? null),
    saveClientId: (k: string, id: string) => {
      clients.set(k, id);
      return Promise.resolve();
    },
  };
}

describe('extension sign-in', () => {
  it('computes the PKCE challenge like the server', async () => {
    const verifier = base64url(new Uint8Array(32).fill(7));
    expect(await pkceChallenge(verifier)).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
  });

  it('registers once, then exchanges the code with the verifier', async () => {
    const { f, seen } = server();
    const d = deps(
      f,
      seen,
      (u) => `${REDIRECT}?code=pxa_code&state=${u.searchParams.get('state') ?? ''}`,
    );
    expect(await signIn(API, d)).toBe('ap_ak_token');
    expect(await signIn(API, d)).toBe('ap_ak_token');
    expect(seen.registrations).toBe(1);
    expect(seen.tokenBody?.get('client_id')).toBe('pxc_1');
    expect(seen.tokenBody?.get('redirect_uri')).toBe(REDIRECT);
  });

  it('refuses a mismatched state and reports a denial', async () => {
    const { f, seen } = server();
    await expect(
      signIn(
        API,
        deps(f, seen, () => `${REDIRECT}?code=pxa_code&state=forged`),
      ),
    ).rejects.toThrow('did not match');
    await expect(
      signIn(
        API,
        deps(
          f,
          seen,
          (u) => `${REDIRECT}?error=access_denied&state=${u.searchParams.get('state') ?? ''}`,
        ),
      ),
    ).rejects.toThrow('declined');
  });
});

describe('extension API client', () => {
  it('sends the key and the extension header, and surfaces API errors', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const f: typeof fetch = (input, init) => {
      calls.push({ url: urlOf(input), init });
      if (urlOf(input).endsWith('/run'))
        return Promise.resolve(
          jsonResponse({ error: { code: 'DAILY_CAP', message: 'Daily limit reached' } }, 402),
        );
      return Promise.resolve(jsonResponse({ skills: [] }));
    };
    const api = new SkillsApi(API, 'ap_ak_x', f);
    await api.search(' invoice ');
    expect(calls[0]?.url).toBe(`${API}/v1/skills?limit=30&q=invoice`);
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer ap_ak_x');
    expect(headers['x-privex-client']).toBe('extension');
    const err = await api.run('shout-it', 'hi').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 402, code: 'DAILY_CAP', message: 'Daily limit reached' });
    expect(JSON.parse(body(calls[1]?.init))).toEqual({ input: 'hi', channel: 'extension' });
  });

  it('summarises a scorecard', () => {
    const s = {
      priceUsd: '0.05',
      check: { passed: 4, total: 5, hiddenPassed: 2, hiddenTotal: 2, at: '' },
      usage30d: { uses: 12, runs: 10, successPct: 90, avgMs: 800 },
    } as SkillSummary;
    expect(scoreLine(s)).toBe('$0.05/use · tests 4/5 · 90% ok · 12 uses');
  });
});
