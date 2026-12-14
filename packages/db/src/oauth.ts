/**
 * OAuth for the skills connector: clients (registered, or identified by a metadata document
 * URL), authorization codes, and the token exchange. The access token is an agent API key
 * for a "connection" agent in the user's project, so every existing rule applies to it:
 * pausing the agent, revoking the key, spending limits.
 */
import {
  generateApiKey,
  isAllowedRedirectUri,
  isMetadataClientId,
  OAUTH_CODE_TTL_MS,
  parseClientMetadata,
  randomToken,
  redirectUriMatches,
  sha256Hex,
  verifyPkce,
} from '@aetherpay/core';
import type { Prisma, PrismaClient } from './generated/prisma/client.js';

type Tx = Prisma.TransactionClient | PrismaClient;

/** Metadata documents are fetched again after this long. */
const METADATA_TTL_MS = 86_400_000;

export class OAuthError extends Error {
  constructor(
    /** RFC 6749 error code, e.g. invalid_request, invalid_grant. */
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OAuthError';
  }
}

export interface ResolvedClient {
  id: string;
  name: string;
  redirectUris: string[];
}

/** Dynamic Client Registration (RFC 7591), public clients only. */
export async function registerOAuthClient(
  db: Tx,
  input: { clientName?: unknown; redirectUris?: unknown },
): Promise<ResolvedClient> {
  const uris = input.redirectUris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10)
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris: 1 to 10 URIs');
  if (!uris.every((u): u is string => typeof u === 'string' && isAllowedRedirectUri(u)))
    throw new OAuthError(
      'invalid_redirect_uri',
      'redirect_uris must be https, or http on localhost, without fragments',
    );
  const name =
    typeof input.clientName === 'string' && input.clientName.trim()
      ? input.clientName.trim().slice(0, 80)
      : 'MCP client';
  const id = `pxc_${randomToken(18)}`;
  await db.oAuthClient.create({ data: { id, name, redirectUris: uris } });
  return { id, name, redirectUris: uris };
}

/**
 * Finds a client by id. A client_id that is an https URL is a Client ID Metadata Document:
 * it is fetched (with `fetchJson`, which must refuse private addresses) and cached for a day.
 */
export async function resolveOAuthClient(
  db: Tx,
  clientId: string,
  fetchJson: (url: string) => Promise<unknown>,
  now: Date = new Date(),
): Promise<ResolvedClient | null> {
  if (clientId.length === 0 || clientId.length > 512) return null;
  const row = await db.oAuthClient.findUnique({ where: { id: clientId } });
  if (
    row &&
    (!row.metadataUrl ||
      (row.fetchedAt && now.getTime() - row.fetchedAt.getTime() < METADATA_TTL_MS))
  )
    return { id: row.id, name: row.name, redirectUris: row.redirectUris };
  if (!isMetadataClientId(clientId)) return null;
  let doc: unknown;
  try {
    doc = await fetchJson(clientId);
  } catch {
    return row ? { id: row.id, name: row.name, redirectUris: row.redirectUris } : null;
  }
  const meta = parseClientMetadata(clientId, doc);
  if (!meta) return null;
  await db.oAuthClient.upsert({
    where: { id: clientId },
    create: {
      id: clientId,
      name: meta.clientName,
      redirectUris: meta.redirectUris,
      metadataUrl: true,
      fetchedAt: now,
    },
    update: { name: meta.clientName, redirectUris: meta.redirectUris, fetchedAt: now },
  });
  return { id: clientId, name: meta.clientName, redirectUris: meta.redirectUris };
}

export function checkRedirect(client: ResolvedClient, redirectUri: string): boolean {
  return redirectUriMatches(client.redirectUris, redirectUri);
}

/**
 * The agent a connection uses in a project: one per client name ("Claude", "Privex
 * extension"), created on first sign-in. Its key is issued at the token exchange.
 */
export async function connectionAgent(
  db: Tx,
  projectId: string,
  clientName: string,
): Promise<{ id: string; name: string }> {
  const base = `${clientName.slice(0, 60)} (connected app)`;
  const existing = await db.agent.findFirst({ where: { projectId, name: base } });
  if (existing) return { id: existing.id, name: existing.name };
  const agent = await db.agent.create({
    data: {
      projectId,
      name: base,
      description: 'Created when this app connected through OAuth (skills marketplace).',
    },
  });
  return { id: agent.id, name: agent.name };
}

export async function createAuthorizationCode(
  db: Tx,
  input: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    projectId: string;
    agentId: string;
    userId: string;
    resource: string | null;
    now?: Date;
  },
): Promise<string> {
  const now = input.now ?? new Date();
  const code = `pxa_${randomToken(32)}`;
  await db.oAuthCode.create({
    data: {
      codeHash: sha256Hex(code),
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      projectId: input.projectId,
      agentId: input.agentId,
      userId: input.userId,
      resource: input.resource,
      expiresAt: new Date(now.getTime() + OAUTH_CODE_TTL_MS),
    },
  });
  return code;
}

/**
 * Exchanges a code (once, within 10 minutes, with the PKCE verifier, the same client and
 * redirect URI) for an access token: a new agent API key for the connection agent.
 */
export async function exchangeAuthorizationCode(
  prisma: PrismaClient,
  input: { code: string; clientId: string; redirectUri: string; codeVerifier: string; now?: Date },
): Promise<{ accessToken: string; projectId: string; agentId: string }> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const row = await tx.oAuthCode.findUnique({
      where: { codeHash: sha256Hex(input.code) },
      include: { client: true },
    });
    if (!row) throw new OAuthError('invalid_grant', 'Unknown authorization code');
    // Mark used first: a second exchange of the same code always fails.
    const claimed = await tx.oAuthCode.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: now },
    });
    if (claimed.count === 0)
      throw new OAuthError('invalid_grant', 'Authorization code already used');
    if (row.expiresAt <= now) throw new OAuthError('invalid_grant', 'Authorization code expired');
    if (row.clientId !== input.clientId)
      throw new OAuthError('invalid_grant', 'Code was issued to another client');
    if (row.redirectUri !== input.redirectUri)
      throw new OAuthError('invalid_grant', 'redirect_uri does not match');
    if (!verifyPkce(input.codeVerifier, row.codeChallenge))
      throw new OAuthError('invalid_grant', 'PKCE verification failed');
    const agent = await tx.agent.findUnique({ where: { id: row.agentId } });
    if (!agent || agent.projectId !== row.projectId)
      throw new OAuthError('invalid_grant', 'The connection no longer exists');
    const key = generateApiKey('agent');
    await tx.apiKey.create({
      data: {
        projectId: row.projectId,
        agentId: row.agentId,
        kind: 'AGENT',
        name: `${row.client.name} (OAuth)`,
        prefix: key.displayPrefix,
        hash: key.hash,
        oauthClientId: row.clientId,
      },
    });
    await tx.auditEvent.create({
      data: {
        projectId: row.projectId,
        actor: row.userId,
        action: 'oauth.connected',
        target: row.agentId,
        data: { client: row.client.name, clientId: row.clientId },
      },
    });
    return { accessToken: key.key, projectId: row.projectId, agentId: row.agentId };
  });
}
