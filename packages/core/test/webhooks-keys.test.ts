import { describe, expect, it } from 'vitest';
import {
  apiKeyKind,
  generateApiKey,
  generateWebhookSecret,
  hashApiKey,
  hashesEqual,
  looksLikeApiKey,
  signWebhook,
  verifyWebhook,
} from '../src/index.js';

describe('webhook signatures', () => {
  const secret = generateWebhookSecret();
  const body = JSON.stringify({ id: 'evt_1', type: 'payment.settled' });
  const now = 1_800_000_000;

  it('round-trips', () => {
    const header = signWebhook(secret, body, now);
    expect(verifyWebhook(secret, body, header, { now })).toBe(true);
  });

  it('rejects tampering, wrong secret, staleness and garbage', () => {
    const header = signWebhook(secret, body, now);
    expect(verifyWebhook(secret, `${body} `, header, { now })).toBe(false);
    expect(verifyWebhook(generateWebhookSecret(), body, header, { now })).toBe(false);
    expect(verifyWebhook(secret, body, header, { now: now + 301 })).toBe(false);
    expect(verifyWebhook(secret, body, 'garbage', { now })).toBe(false);
    expect(verifyWebhook(secret, body, undefined, { now })).toBe(false);
    expect(verifyWebhook(secret, body, `t=${now},v1=abcd`, { now })).toBe(false);
  });

  it('accepts any of several v1 signatures (rotation)', () => {
    const header = signWebhook(secret, body, now);
    const other = signWebhook(generateWebhookSecret(), body, now).split(',')[1];
    expect(
      verifyWebhook(secret, body, `${header.split(',')[0]},${other},${header.split(',')[1]}`, {
        now,
      }),
    ).toBe(true);
  });
});

describe('api keys', () => {
  it('generates distinct, hashed keys', () => {
    const a = generateApiKey('server');
    const b = generateApiKey('agent');
    expect(looksLikeApiKey(a.key)).toBe(true);
    expect(looksLikeApiKey(b.key)).toBe(true);
    expect(apiKeyKind(a.key)).toBe('server');
    expect(apiKeyKind(b.key)).toBe('agent');
    expect(apiKeyKind('sk-xyz')).toBeUndefined();
    expect(a.hash).toBe(hashApiKey(a.key));
    expect(a.hash).not.toContain(a.key);
    expect(a.key.startsWith(a.displayPrefix)).toBe(true);
    expect(hashesEqual(a.hash, hashApiKey(a.key))).toBe(true);
    expect(hashesEqual(a.hash, b.hash)).toBe(false);
    expect(looksLikeApiKey('ap_sk_short')).toBe(false);
  });
});
