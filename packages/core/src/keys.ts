/**
 * API keys. Only a SHA-256 hash and a short display prefix are stored; the full key is
 * shown once at creation. Keys are 32 random bytes, so a fast hash is appropriate.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type ApiKeyKind = 'server' | 'agent';

const PREFIX: Record<ApiKeyKind, string> = { server: 'ap_sk_', agent: 'ap_ak_' };

export interface GeneratedKey {
  key: string;
  /** First characters, safe to display (e.g. `ap_sk_3fA9x2`). */
  displayPrefix: string;
  hash: string;
}

export function generateApiKey(kind: ApiKeyKind): GeneratedKey {
  const key = `${PREFIX[kind]}${randomBytes(32).toString('base64url')}`;
  return { key, displayPrefix: key.slice(0, 12), hash: hashApiKey(key) };
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

export function apiKeyKind(key: string): ApiKeyKind | undefined {
  if (key.startsWith(PREFIX.server)) return 'server';
  if (key.startsWith(PREFIX.agent)) return 'agent';
  return undefined;
}

/** Format check before any DB lookup (cheap rejection of garbage). */
export function looksLikeApiKey(key: string): boolean {
  return /^ap_(sk|ak)_[A-Za-z0-9_-]{43}$/.test(key);
}

export function hashesEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}
