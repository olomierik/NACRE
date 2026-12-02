import { describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey, isApiKeyFormat } from './api-keys.js';

describe('api keys', () => {
  it('generates well-formed, unique keys', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(isApiKeyFormat(a.secret)).toBe(true);
    expect(a.secret).not.toBe(b.secret);
    expect(a.prefix).toBe(a.secret.slice(0, 12));
    expect(a.prefix.startsWith('nk_live_')).toBe(true);
  });

  it('stores a SHA-256 hash, not the secret', () => {
    const k = generateApiKey();
    expect(k.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(k.hash).toBe(hashApiKey(k.secret));
    expect(k.hash).not.toContain(k.secret);
  });

  it('matches a known SHA-256 vector', () => {
    expect(hashApiKey('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('rejects malformed keys', () => {
    expect(isApiKeyFormat('nk_live_short')).toBe(false);
    expect(isApiKeyFormat('sk-' + 'a'.repeat(48))).toBe(false);
  });
});
