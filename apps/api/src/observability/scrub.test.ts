import { describe, expect, it } from 'vitest';
import { scrubEvent, scrubString, scrubValue } from './scrub.js';

const SECRETS = [
  'nk_live_abcdEFGH1234567890abcdEFGH',
  'sk-proj-ABCDEFGHIJKLMNOP1234',
  'sk-ant-api03-SECRETSECRET',
  'sk_live_51Habcdefghijk',
  'rk_test_51Habcdefghijk',
  'whsec_abcdefghijklmnop',
  'AIzaSyA1234567890abcdefghijklmnopqrstuv',
  'Bearer eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
  'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
];

describe('scrubString', () => {
  it('redacts every kind of secret we handle', () => {
    for (const s of SECRETS) {
      const out = scrubString(`failed with ${s} attached`);
      expect(out).not.toContain(s);
      expect(out).toContain('[redacted]');
    }
  });
  it('leaves ordinary text alone', () => {
    expect(scrubString('upstream returned 503 for model test/echo')).toBe(
      'upstream returned 503 for model test/echo',
    );
  });
});

describe('scrubValue', () => {
  it('drops sensitive fields and scrubs nested strings', () => {
    const v = scrubValue({
      headers: { authorization: 'Bearer x', 'x-request-id': 'req_1' },
      messages: [{ role: 'user', content: 'my secret prompt' }],
      note: `key ${SECRETS[1] ?? ''}`,
      deep: { list: [SECRETS[0] ?? ''] },
    });
    const json = JSON.stringify(v);
    expect(json).not.toContain('my secret prompt');
    for (const s of SECRETS.slice(0, 2)) expect(json).not.toContain(s);
    expect(v).toMatchObject({ headers: { 'x-request-id': 'req_1' } });
  });
});

describe('scrubEvent', () => {
  it('removes request, user and breadcrumbs and scrubs exception text', () => {
    const e = scrubEvent({
      request: { headers: { authorization: 'Bearer abc' }, data: '{"messages":[]}' },
      user: { email: 'dev@example.com', ip_address: '1.2.3.4' },
      breadcrumbs: [{ message: 'x' }],
      message: `boom ${SECRETS[0] ?? ''}`,
      exception: {
        values: [
          {
            value: `upstream rejected ${SECRETS[2] ?? ''}`,
            stacktrace: { frames: [{ vars: { apiKey: 'sk-ant-xxxxxxxxxxx' } }] },
          },
        ],
      },
      extra: { body: 'prompt text', requestId: 'req_9' },
    });
    const json = JSON.stringify(e);
    expect(e.request).toBeUndefined();
    expect(e.user).toBeUndefined();
    expect(e.breadcrumbs).toBeUndefined();
    for (const s of SECRETS) expect(json).not.toContain(s);
    expect(json).not.toContain('prompt text');
    expect(json).not.toContain('sk-ant-xxxxxxxxxxx');
    expect(e.extra).toMatchObject({ requestId: 'req_9' });
  });
});
