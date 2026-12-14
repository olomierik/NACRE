/**
 * Signs the extension in to the skills marketplace with OAuth 2.1: dynamic client
 * registration, authorization code with PKCE (S256), no client secret. The browser parts
 * (opening the consent window, storage) are passed in, so this runs in tests too.
 */

export interface ServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
}

export interface OAuthDeps {
  fetch: typeof fetch;
  /** Opens the consent page and resolves with the URL it redirected to. */
  launch: (url: string) => Promise<string>;
  redirectUri: string;
  /** Remembered client ids, by API and redirect URI (registration happens once). */
  loadClientId: (key: string) => Promise<string | null>;
  saveClientId: (key: string, id: string) => Promise<void>;
  random?: (bytes: number) => Uint8Array;
}

export const CLIENT_NAME = 'Privex Skills extension';
export const SCOPE = 'skills';

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

async function json<T>(res: Response, what: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const detail =
      typeof body.error_description === 'string'
        ? body.error_description
        : typeof body.error === 'string'
          ? body.error
          : `HTTP ${String(res.status)}`;
    throw new Error(`${what}: ${detail}`);
  }
  return body as T;
}

export async function discover(apiUrl: string, f: typeof fetch): Promise<ServerMetadata> {
  const meta = await json<ServerMetadata>(
    await f(`${apiUrl}/.well-known/oauth-authorization-server`),
    'Finding the sign-in server',
  );
  if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.registration_endpoint)
    throw new Error('The server does not offer sign-in');
  return meta;
}

/** Runs the whole flow and returns the access token (the connection's key). */
export async function signIn(apiUrl: string, deps: OAuthDeps): Promise<string> {
  const rand = deps.random ?? randomBytes;
  const meta = await discover(apiUrl, deps.fetch);
  const key = `${apiUrl}|${deps.redirectUri}`;
  let clientId = await deps.loadClientId(key);
  if (!clientId) {
    const reg = await json<{ client_id: string }>(
      await deps.fetch(meta.registration_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: CLIENT_NAME,
          redirect_uris: [deps.redirectUri],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code'],
          response_types: ['code'],
          scope: SCOPE,
        }),
      }),
      'Registering the extension',
    );
    clientId = reg.client_id;
    await deps.saveClientId(key, clientId);
  }

  const verifier = base64url(rand(32));
  const state = base64url(rand(16));
  const auth = new URL(meta.authorization_endpoint);
  auth.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: deps.redirectUri,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: 'S256',
    scope: SCOPE,
    state,
    resource: `${apiUrl}/mcp/skills`,
  }).toString();

  const back = new URL(await deps.launch(auth.toString()));
  if (back.searchParams.get('state') !== state) throw new Error('Sign-in answer did not match');
  const error = back.searchParams.get('error');
  if (error)
    throw new Error(
      error === 'access_denied' ? 'You declined the connection' : `Sign-in failed: ${error}`,
    );
  const code = back.searchParams.get('code');
  if (!code) throw new Error('Sign-in returned no code');

  const token = await json<{ access_token: string }>(
    await deps.fetch(meta.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: deps.redirectUri,
        code_verifier: verifier,
      }).toString(),
    }),
    'Finishing sign-in',
  );
  if (!token.access_token) throw new Error('Sign-in returned no token');
  return token.access_token;
}
