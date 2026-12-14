import { pkceS256, randomToken } from '@aetherpay/core';
import {
  addSkillTest,
  connectionAgent,
  createAuthorizationCode,
  publishSkill,
  saveSkillDraft,
  type SkillModel,
} from '@aetherpay/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createFixture,
  db,
  ENCRYPTION_KEY,
  resetDb,
  startApi,
  type RunningApi,
} from './helpers.js';

const API_URL = 'https://api.privex.test';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CIMD = 'https://client.example/oauth/metadata.json';

const fakeModel: SkillModel = {
  name: 'fake',
  complete: (_i, input) => Promise.resolve(input.toUpperCase()),
};

let api: RunningApi;
let metadataFetches = 0;

beforeAll(async () => {
  api = await startApi([], {
    publicApiUrl: API_URL,
    dashboardUrl: 'https://privex.test',
    skillEngine: {
      model: fakeModel,
      post: () => Promise.reject(new Error('no endpoints here')),
      encryptionKey: ENCRYPTION_KEY,
    },
    fetchClientMetadata: (url) => {
      metadataFetches++;
      if (url !== CIMD) return Promise.reject(new Error('not found'));
      return Promise.resolve({
        client_id: CIMD,
        client_name: 'Example Desktop',
        redirect_uris: ['http://127.0.0.1/callback'],
      });
    },
  });
});

afterAll(async () => {
  await api.close();
});

beforeEach(async () => {
  await resetDb();
  await db().$executeRawUnsafe(`TRUNCATE "OAuthClient" CASCADE`);
  metadataFetches = 0;
});

async function post(path: string, body: unknown, form = false) {
  const res = await fetch(`${api.url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
    body: form
      ? new URLSearchParams(body as Record<string, string>).toString()
      : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** What the dashboard's consent page does when the user clicks Allow. */
async function approve(clientId: string, clientName: string, projectId: string, redirect: string) {
  const verifier = randomToken(32);
  const agent = await connectionAgent(db(), projectId, clientName);
  const code = await createAuthorizationCode(db(), {
    clientId,
    redirectUri: redirect,
    codeChallenge: pkceS256(verifier),
    projectId,
    agentId: agent.id,
    userId: 'user-1',
    resource: `${API_URL}/mcp/skills`,
  });
  return { code, verifier, agent };
}

async function mcp(key: string | null, method: string, params: unknown = {}) {
  const res = await fetch(`${api.url}/mcp/skills`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    json: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
  };
}

describe('Claude connector: OAuth', () => {
  it('publishes discovery metadata', async () => {
    const res = await fetch(`${api.url}/.well-known/oauth-protected-resource/mcp/skills`);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toMatchObject({
      resource: `${API_URL}/mcp/skills`,
      authorization_servers: [API_URL],
      scopes_supported: ['skills'],
    });
    const as = (await (
      await fetch(`${api.url}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: API_URL,
      authorization_endpoint: 'https://privex.test/oauth/authorize',
      token_endpoint: `${API_URL}/oauth/token`,
      registration_endpoint: `${API_URL}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    });
  });

  it('registers a client and exchanges a code once, with PKCE', async () => {
    const reg = await post('/oauth/register', {
      client_name: 'Claude',
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
    });
    expect(reg.status).toBe(201);
    const clientId = reg.json.client_id as string;
    expect(clientId).toMatch(/^pxc_/);

    const bad = await post('/oauth/register', { redirect_uris: ['http://evil.example/cb'] });
    expect(bad.json.error).toBe('invalid_redirect_uri');
    const secretClient = await post('/oauth/register', {
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'client_secret_basic',
    });
    expect(secretClient.json.error).toBe('invalid_client_metadata');

    const fx = await createFixture();
    const { code, verifier, agent } = await approve(clientId, 'Claude', fx.projectId, REDIRECT);
    expect(agent.name).toBe('Claude (connected app)');

    const wrongVerifier = await post(
      '/oauth/token',
      {
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: randomToken(32),
      },
      true,
    );
    expect(wrongVerifier.json.error).toBe('invalid_grant');

    // The failed attempt used the code up: start again.
    const again = await approve(clientId, 'Claude', fx.projectId, REDIRECT);
    expect(again.agent.id).toBe(agent.id);
    const token = await post(
      '/oauth/token',
      {
        grant_type: 'authorization_code',
        code: again.code,
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: again.verifier,
      },
      true,
    );
    expect(token.status).toBe(200);
    expect(token.json).toMatchObject({ token_type: 'Bearer', scope: 'skills' });
    expect(token.json.access_token).toMatch(/^ap_ak_/);

    const replay = await post('/oauth/token', {
      grant_type: 'authorization_code',
      code: again.code,
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_verifier: again.verifier,
    });
    expect(replay.json.error).toBe('invalid_grant');
    expect(verifier).not.toBe(again.verifier);

    const key = await db().apiKey.findFirstOrThrow({ where: { agentId: agent.id } });
    expect(key.oauthClientId).toBe(clientId);
  });

  it('accepts a client metadata document as client_id', async () => {
    const fx = await createFixture();
    const redirect = 'http://127.0.0.1:53111/callback'; // loopback: any port
    // The consent page resolves the client first; simulate by resolving through the token route.
    const unknown = await post('/oauth/token', {
      grant_type: 'authorization_code',
      code: 'x',
      client_id: 'https://client.example/missing.json',
    });
    expect(unknown.status).toBe(401);

    const { resolveOAuthClient } = await import('@aetherpay/db');
    const client = await resolveOAuthClient(db(), CIMD, () =>
      Promise.resolve({
        client_id: CIMD,
        client_name: 'Example Desktop',
        redirect_uris: ['http://127.0.0.1/callback'],
      }),
    );
    expect(client?.name).toBe('Example Desktop');
    const { code, verifier } = await approve(CIMD, 'Example Desktop', fx.projectId, redirect);
    const token = await post('/oauth/token', {
      grant_type: 'authorization_code',
      code,
      client_id: CIMD,
      redirect_uri: redirect,
      code_verifier: verifier,
    });
    expect(token.status).toBe(200);
    expect(metadataFetches).toBe(1); // only the missing document; the cached one is reused
  });
});

describe('Claude connector: /mcp/skills', () => {
  it('asks for sign-in with a discovery link', async () => {
    const res = await mcp(null, 'tools/list');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${API_URL}/.well-known/oauth-protected-resource/mcp/skills", scope="skills"`,
    );
    const fx = await createFixture();
    expect((await mcp(fx.serverKey, 'tools/list')).status).toBe(401);
  });

  it('lists the marketplace tools and runs a skill', async () => {
    const seller = await createFixture();
    const buyer = await createFixture();
    const { skill } = await saveSkillDraft(db(), ENCRYPTION_KEY, {
      projectId: seller.projectId,
      slug: 'shout-it',
      draft: {
        name: 'Shout it',
        summary: 'Turns any text into capital letters',
        category: 'writing',
        kind: 'INSTRUCTIONS',
        instructions: 'Rewrite the input in capital letters and nothing else.',
        inputHint: 'Any text',
        priceUsd: '0',
      },
    });
    await addSkillTest(db(), {
      skillId: skill.id,
      source: 'SELLER',
      name: 'shouts',
      input: 'hi',
      checks: [{ type: 'contains', value: 'HI' }],
      hidden: false,
    });
    await publishSkill(db(), { projectId: seller.projectId, skillId: skill.id });

    await mcp(buyer.agentKey, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    const list = await mcp(buyer.agentKey, 'tools/list');
    expect(list.status).toBe(200);
    const tools = (list.json.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(tools.sort()).toEqual(
      ['find_skills', 'get_skill', 'my_skills', 'pin_skill', 'skills_account', 'use_skill'].sort(),
    );

    const found = await mcp(buyer.agentKey, 'tools/call', {
      name: 'find_skills',
      arguments: { query: 'capital' },
    });
    expect(JSON.stringify(found.json)).toContain('shout-it');

    const used = await mcp(buyer.agentKey, 'tools/call', {
      name: 'use_skill',
      arguments: { slug: 'shout-it', input: 'quiet words' },
    });
    const text = JSON.stringify(used.json);
    expect(text).toContain('QUIET WORDS');
    expect(text).toContain('made by a third party');

    const read = await mcp(buyer.agentKey, 'tools/call', {
      name: 'get_skill',
      arguments: { slug: 'shout-it' },
    });
    expect(JSON.stringify(read.json)).toContain('Rewrite the input in capital letters');

    const runs = await db().skillRun.findMany({ where: { buyerProjectId: buyer.projectId } });
    expect(runs.map((r) => r.mode).sort()).toEqual(['READ', 'RUN']);
  });
});
