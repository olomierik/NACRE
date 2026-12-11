import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, loadEncryptionKey } from '../src/secrets.js';

describe('field encryption', () => {
  const key = randomBytes(32);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptSecret('whsec_abc', key);
    const b = encryptSecret('whsec_abc', key);
    expect(a).not.toBe(b);
    expect(a.startsWith('v1:')).toBe(true);
    expect(decryptSecret(a, key)).toBe('whsec_abc');
  });

  it('rejects tampering and the wrong key', () => {
    const sealed = encryptSecret('secret', key);
    const parts = sealed.split(':');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join(':'), key)).toThrow();
    expect(() => decryptSecret(sealed, randomBytes(32))).toThrow();
  });

  it('loads 32-byte keys from base64 or hex only', () => {
    expect(loadEncryptionKey(key.toString('base64'))).toEqual(key);
    expect(loadEncryptionKey(key.toString('hex'))).toEqual(key);
    expect(() => loadEncryptionKey('short')).toThrow('32 bytes');
    // With no argument it reads the environment; make sure it is unset here (CI sets it).
    vi.stubEnv('AETHERPAY_ENCRYPTION_KEY', undefined);
    expect(() => loadEncryptionKey(undefined)).toThrow('not set');
  });
});
