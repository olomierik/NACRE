/**
 * OAuth 2.1 authorization server for the skills connector, with the protected-resource
 * metadata MCP clients use to find it. The user approves on the dashboard (the
 * authorization endpoint); registration and the token exchange happen here.
 *
 * - RFC 9728 protected resource metadata, RFC 8414 server metadata
 * - RFC 7591 dynamic registration, and Client ID Metadata Documents (https client_id)
 * - authorization code + PKCE (S256 only), public clients only, no refresh tokens: the
 *   access token is the connection's key and lasts until the user revokes it
 */
import { SKILLS_SCOPE } from '@aetherpay/core';
import {
  exchangeAuthorizationCode,
  OAuthError,
  registerOAuthClient,
  resolveOAuthClient,
  type PrismaClient,
} from '@aetherpay/db';
import type { Context, Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppVariables } from '../auth.js';
import { ipRateLimit } from './skills.js';

type Env = { Variables: AppVariables };

export interface OAuthDeps {
  prisma: PrismaClient;
  /** This API's public URL (the issuer, and the MCP resource's origin). */
  apiUrl: string;
  /** The dashboard's public URL (the authorization endpoint lives there). */
  dashboardUrl: string;
  /** Fetches a client metadata document (must refuse private addresses). */
  fetchJson: (url: string) => Promise<unknown>;
  now?: () => Date;
}

export const SKILLS_MCP_PATH = '/mcp/skills';

export function resourceMetadataUrl(apiUrl: string): string {
  return `${apiUrl}/.well-known/oauth-protected-resource${SKILLS_MCP_PATH}`;
}

function oauthError(c: Context, err: unknown) {
  if (err instanceof OAuthError)
    return c.json({ error: err.code, error_description: err.message }, 400);
  throw err;
}

async function formOrJson(c: Context): Promise<Record<string, unknown>> {
  const type = c.req.header('content-type') ?? '';
  if (type.includes('application/json')) {
    try {
      const body = (await c.req.json()) as unknown;
      return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  const form = await c.req.parseBody();
  return Object.fromEntries(Object.entries(form).filter(([, v]) => typeof v === 'string'));
}

export function registerOAuthRoutes(app: Hono<Env>, deps: OAuthDeps): void {
  const api = deps.apiUrl.replace(/\/+$/, '');
  const dash = deps.dashboardUrl.replace(/\/+$/, '');
  const now = deps.now ?? (() => new Date());
  const open = cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'] });
  app.use('/.well-known/*', open);
  app.use('/oauth/*', open);

  const resource = (c: Context) => {
    c.header('Cache-Control', 'public, max-age=3600');
    return c.json({
      resource: `${api}${SKILLS_MCP_PATH}`,
      authorization_servers: [api],
      scopes_supported: [SKILLS_SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Privex Labs skills marketplace',
      resource_documentation: `${dash}/skills`,
    });
  };
  app.get(`/.well-known/oauth-protected-resource${SKILLS_MCP_PATH}`, resource);
  app.get('/.well-known/oauth-protected-resource', resource);

  app.get('/.well-known/oauth-authorization-server', (c) => {
    c.header('Cache-Control', 'public, max-age=3600');
    return c.json({
      issuer: api,
      authorization_endpoint: `${dash}/oauth/authorize`,
      token_endpoint: `${api}/oauth/token`,
      registration_endpoint: `${api}/oauth/register`,
      scopes_supported: [SKILLS_SCOPE],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      service_documentation: `${dash}/skills`,
    });
  });

  app.post('/oauth/register', ipRateLimit(1, 10), async (c) => {
    const body = await formOrJson(c);
    const method = body.token_endpoint_auth_method;
    if (method !== undefined && method !== 'none')
      return c.json(
        {
          error: 'invalid_client_metadata',
          error_description:
            'Only public clients (token_endpoint_auth_method "none") are supported',
        },
        400,
      );
    try {
      const client = await registerOAuthClient(deps.prisma, {
        clientName: body.client_name,
        redirectUris: body.redirect_uris,
      });
      return c.json(
        {
          client_id: client.id,
          client_name: client.name,
          redirect_uris: client.redirectUris,
          client_id_issued_at: Math.floor(now().getTime() / 1000),
          grant_types: ['authorization_code'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          scope: SKILLS_SCOPE,
        },
        201,
      );
    } catch (err) {
      return oauthError(c, err);
    }
  });

  app.post('/oauth/token', ipRateLimit(5, 20), async (c) => {
    c.header('Cache-Control', 'no-store');
    const body = await formOrJson(c);
    const str = (k: string) => (typeof body[k] === 'string' ? body[k] : '');
    if (str('grant_type') !== 'authorization_code')
      return c.json(
        { error: 'unsupported_grant_type', error_description: 'Use authorization_code' },
        400,
      );
    const clientId = str('client_id');
    if (!clientId)
      return c.json({ error: 'invalid_request', error_description: 'client_id is required' }, 400);
    // A metadata-document client may be seen here first (e.g. after a server restart).
    const client = await resolveOAuthClient(deps.prisma, clientId, deps.fetchJson, now());
    if (!client)
      return c.json({ error: 'invalid_client', error_description: 'Unknown client' }, 401);
    try {
      const t = await exchangeAuthorizationCode(deps.prisma, {
        code: str('code'),
        clientId,
        redirectUri: str('redirect_uri'),
        codeVerifier: str('code_verifier'),
        now: now(),
      });
      return c.json({ access_token: t.accessToken, token_type: 'Bearer', scope: SKILLS_SCOPE });
    } catch (err) {
      return oauthError(c, err);
    }
  });
}
