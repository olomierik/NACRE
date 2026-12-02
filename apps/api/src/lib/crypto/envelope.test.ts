import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DecryptionError, decryptSecret, encryptSecret, last4 } from './envelope.js';

const master = randomBytes(32);
const ctx = 'provider:abc:platform_key';

describe('envelope encryption', () => {
  it('round-trips and never stores plaintext', () => {
    const secret = 'sk-test-THE-SECRET-VALUE-1234';
    const enc = encryptSecret(secret, master, ctx);
    expect(enc.ciphertext.toString('latin1')).not.toContain('THE-SECRET');
    expect(enc.wrappedDataKey.length).toBe(1 + 12 + 16 + 32);
    expect(decryptSecret(enc, master, ctx)).toBe(secret);
  });

  it('uses a fresh data key and IV every time', () => {
    const a = encryptSecret('same', master, ctx);
    const b = encryptSecret('same', master, ctx);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(a.wrappedDataKey.equals(b.wrappedDataKey)).toBe(false);
  });

  it('fails with the wrong master key, wrong context, or tampering', () => {
    const enc = encryptSecret('secret', master, ctx);
    expect(() => decryptSecret(enc, randomBytes(32), ctx)).toThrow(DecryptionError);
    expect(() => decryptSecret(enc, master, 'provider:other:platform_key')).toThrow(
      DecryptionError,
    );
    const tampered = Buffer.from(enc.ciphertext);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
    expect(() => decryptSecret({ ...enc, ciphertext: tampered }, master, ctx)).toThrow(
      DecryptionError,
    );
    expect(() => decryptSecret({ ...enc, ciphertext: Buffer.from([9, 9]) }, master, ctx)).toThrow(
      DecryptionError,
    );
  });

  it('rejects master keys of the wrong size', () => {
    expect(() => encryptSecret('x', randomBytes(16), ctx)).toThrow(/32 bytes/);
  });

  it('shows only the last 4 characters', () => {
    expect(last4('sk-abcdef1234')).toBe('1234');
  });
});
