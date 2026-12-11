/**
 * Field-level encryption for secrets the platform must be able to read back (webhook
 * signing secrets, facilitator auth headers). AES-256-GCM with a random 96-bit IV.
 *
 * AETHERPAY_ENCRYPTION_KEY: 32 bytes, base64 or hex. Generate with
 *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 *
 * Format: "v1:<iv b64url>:<tag b64url>:<ciphertext b64url>".
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

export function loadEncryptionKey(raw = process.env.AETHERPAY_ENCRYPTION_KEY): Buffer {
  if (!raw) throw new Error('AETHERPAY_ENCRYPTION_KEY is not set');
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32)
    throw new Error('AETHERPAY_ENCRYPTION_KEY must be 32 bytes (base64 or hex)');
  return key;
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ct.toString('base64url'),
  ].join(':');
}

export function decryptSecret(sealed: string, key: Buffer): string {
  const [version, iv, tag, ct] = sealed.split(':');
  if (version !== VERSION || !iv || !tag || ct === undefined)
    throw new Error('Unrecognized secret format');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString(
    'utf8',
  );
}
