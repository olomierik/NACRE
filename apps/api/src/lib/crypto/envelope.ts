import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Envelope encryption for provider API keys (platform keys now, BYOK keys in M3c).
 *
 * Uses Node's built-in AES-256-GCM (OpenSSL) — no hand-written primitives.
 * - A fresh random 256-bit data key encrypts each secret.
 * - The data key is wrapped (encrypted) with the master key from env/KMS.
 * - `context` (e.g. "provider:<id>:platform_key") is bound as AAD to both layers, so a
 *   ciphertext copied into another row fails to decrypt.
 *
 * Blob layout: version(1) | iv(12) | tag(16) | ciphertext.
 */
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export interface EncryptedSecret {
  ciphertext: Buffer;
  wrappedDataKey: Buffer;
}

export class DecryptionError extends Error {
  override readonly name = 'DecryptionError';
}

function seal(key: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

function open(key: Buffer, blob: Buffer, aad: Buffer): Buffer {
  if (blob.length < 1 + IV_BYTES + TAG_BYTES || blob[0] !== VERSION) {
    throw new DecryptionError('Unsupported or corrupt ciphertext');
  }
  const iv = blob.subarray(1, 1 + IV_BYTES);
  const tag = blob.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const ct = blob.subarray(1 + IV_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new DecryptionError('Decryption failed');
  }
}

function assertKey(masterKey: Buffer): void {
  if (masterKey.length !== KEY_BYTES) throw new Error('Master key must be 32 bytes');
}

export function encryptSecret(
  plaintext: string,
  masterKey: Buffer,
  context: string,
): EncryptedSecret {
  assertKey(masterKey);
  const aad = Buffer.from(context, 'utf8');
  const dataKey = randomBytes(KEY_BYTES);
  try {
    return {
      ciphertext: seal(dataKey, Buffer.from(plaintext, 'utf8'), aad),
      wrappedDataKey: seal(masterKey, dataKey, aad),
    };
  } finally {
    dataKey.fill(0);
  }
}

export function decryptSecret(secret: EncryptedSecret, masterKey: Buffer, context: string): string {
  assertKey(masterKey);
  const aad = Buffer.from(context, 'utf8');
  const dataKey = open(masterKey, secret.wrappedDataKey, aad);
  try {
    return open(dataKey, secret.ciphertext, aad).toString('utf8');
  } finally {
    dataKey.fill(0);
  }
}

/** Last 4 characters, the only part of a provider key we ever show. */
export function last4(secret: string): string {
  return secret.slice(-4);
}

export const platformKeyContext = (providerId: string) => `provider:${providerId}:platform_key`;

/** BYOK keys are bound to their account and provider (one key per pair). */
export const byokKeyContext = (accountId: string, providerId: string) =>
  `byok:${accountId}:${providerId}`;
