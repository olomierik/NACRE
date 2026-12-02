import { createHash, randomBytes } from 'node:crypto';

export const API_KEY_PREFIX = 'nk_live_';
/** Characters of the key stored and shown in listings, e.g. "nk_live_abcd". */
export const API_KEY_VISIBLE_CHARS = API_KEY_PREFIX.length + 4;
const API_KEY_RE = /^nk_live_[A-Za-z0-9_-]{43}$/;

export interface GeneratedApiKey {
  /** Full secret. Return it to the user once; never store or log it. */
  secret: string;
  prefix: string;
  hash: string;
}

export function hashApiKey(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function isApiKeyFormat(value: string): boolean {
  return API_KEY_RE.test(value);
}

/** 256 bits from the OS CSPRNG, base64url encoded. */
export function generateApiKey(): GeneratedApiKey {
  const secret = API_KEY_PREFIX + randomBytes(32).toString('base64url');
  return { secret, prefix: secret.slice(0, API_KEY_VISIBLE_CHARS), hash: hashApiKey(secret) };
}
