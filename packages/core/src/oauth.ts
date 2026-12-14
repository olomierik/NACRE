/**
 * OAuth 2.1 helpers for the skills connector (Claude, ChatGPT, the browser extension and other
 * MCP clients). Public clients only: no client secrets, PKCE with S256 is required.
 */
import { createHash, randomBytes } from 'node:crypto';

/** Scope granted to a connection: find, read and run marketplace skills within its limits. */
export const SKILLS_SCOPE = 'skills';
export const OAUTH_CODE_TTL_MS = 10 * 60_000;

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** RFC 7636 S256: BASE64URL(SHA256(verifier)) must equal the challenge. */
export function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return pkceS256(verifier) === challenge;
}

export function isValidCodeChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

/**
 * Redirect URIs a public client may register: https anywhere, or http only on loopback
 * (command-line clients such as Claude Code listen on localhost). No fragments.
 */
export function isAllowedRedirectUri(raw: string): boolean {
  if (raw.length > 2048) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') {
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  }
  return false;
}

/**
 * A client may use a redirect URI it registered. Loopback URIs match on any port
 * (RFC 8252 §7.3): native apps pick a free port at sign-in time.
 */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (req.protocol !== 'http:') return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        reg.protocol === 'http:' &&
        reg.hostname === req.hostname &&
        reg.pathname === req.pathname &&
        reg.search === req.search
      );
    } catch {
      return false;
    }
  });
}

/**
 * Client ID Metadata Documents: a client_id that is an https URL with a path names a JSON
 * document the client publishes about itself (used by Claude and other MCP clients).
 */
export function isMetadataClientId(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    return u.protocol === 'https:' && u.pathname.length > 1 && !u.hash && !u.username;
  } catch {
    return false;
  }
}

export interface ClientMetadata {
  clientName: string;
  redirectUris: string[];
}

/** Validates a fetched Client ID Metadata Document. */
export function parseClientMetadata(clientId: string, raw: unknown): ClientMetadata | null {
  if (!raw || typeof raw !== 'object') return null;
  const doc = raw as Record<string, unknown>;
  if (doc.client_id !== clientId) return null;
  const uris = doc.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) return null;
  if (!uris.every((u): u is string => typeof u === 'string' && isAllowedRedirectUri(u)))
    return null;
  const name =
    typeof doc.client_name === 'string' && doc.client_name.trim()
      ? doc.client_name.trim().slice(0, 80)
      : new URL(clientId).hostname;
  return { clientName: name, redirectUris: uris };
}
