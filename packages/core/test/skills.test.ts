import { describe, expect, it } from 'vitest';
import {
  describeCheck,
  gradeOutput,
  isAllowedRedirectUri,
  isMetadataClientId,
  parseClientMetadata,
  parseJsonOutput,
  pkceS256,
  redirectUriMatches,
  signSkillRequest,
  skillBadge,
  skillDraftSchema,
  skillFingerprint,
  skillImportSchema,
  skillTestSchema,
  splitCharge,
  untrustedSkillOutput,
  verifyPkce,
  verifySkillRequest,
  type SkillCheck,
} from '../src/index.js';

const draft = {
  name: 'Invoice extractor',
  summary: 'Pulls totals and dates out of invoice text',
  category: 'data-extraction',
  kind: 'INSTRUCTIONS',
  instructions: 'Read the invoice and answer with JSON {"total": number, "date": "YYYY-MM-DD"}.',
  inputHint: 'The text of one invoice',
  priceUsd: '0.05',
} as const;

describe('skill drafts', () => {
  it('accepts a valid draft with defaults', () => {
    const d = skillDraftSchema.parse(draft);
    expect(d.freeTrialRuns).toBe(3);
    expect(d.description).toBe('');
  });

  it('needs instructions or an https endpoint depending on the kind', () => {
    expect(skillDraftSchema.safeParse({ ...draft, instructions: 'short' }).success).toBe(false);
    expect(
      skillDraftSchema.safeParse({ ...draft, kind: 'ENDPOINT', instructions: '' }).success,
    ).toBe(false);
    expect(
      skillDraftSchema.safeParse({
        ...draft,
        kind: 'ENDPOINT',
        instructions: '',
        endpointUrl: 'http://api.example.com/run',
      }).success,
    ).toBe(false);
    expect(
      skillDraftSchema.safeParse({
        ...draft,
        kind: 'ENDPOINT',
        instructions: '',
        endpointUrl: 'https://api.example.com/run',
      }).success,
    ).toBe(true);
  });

  it('caps the price', () => {
    expect(skillDraftSchema.safeParse({ ...draft, priceUsd: '100' }).success).toBe(true);
    expect(skillDraftSchema.safeParse({ ...draft, priceUsd: '100.01' }).success).toBe(false);
    expect(skillDraftSchema.safeParse({ ...draft, priceUsd: '-1' }).success).toBe(false);
  });
});

describe('grading', () => {
  const g = (checks: SkillCheck[], output: string, ms = 100) => gradeOutput(checks, output, ms);

  it('text checks', () => {
    expect(g([{ type: 'contains', value: 'TOTAL' }], 'the total is 5').passed).toBe(true);
    expect(g([{ type: 'contains', value: 'TOTAL', caseSensitive: true }], 'total').passed).toBe(
      false,
    );
    expect(g([{ type: 'not_contains', value: 'error' }], 'Error!').passed).toBe(false);
    expect(g([{ type: 'contains_all', values: ['a', 'b'] }], 'a b').passed).toBe(true);
    expect(g([{ type: 'contains_all', values: ['a', 'z'] }], 'a b').passed).toBe(false);
    expect(g([{ type: 'contains_any', values: ['x', 'b'] }], 'a b').passed).toBe(true);
    expect(g([{ type: 'equals', value: ' Yes ' }], 'yes\n').passed).toBe(true);
    expect(g([{ type: 'min_length', chars: 5 }], 'abcd').passed).toBe(false);
    expect(g([{ type: 'max_length', chars: 5 }], 'abcd').passed).toBe(true);
    expect(g([{ type: 'max_ms', ms: 500 }], 'x', 501).passed).toBe(false);
  });

  it('JSON checks, also inside a code fence', () => {
    const out = '```json\n{"invoice":{"total":"42.5","items":[{"name":"Tea"}]},"paid":false}\n```';
    expect(parseJsonOutput(out).ok).toBe(true);
    expect(g([{ type: 'json_valid' }], out).passed).toBe(true);
    expect(g([{ type: 'json_valid' }], 'not json').passed).toBe(false);
    expect(g([{ type: 'json_field_equals', path: 'invoice.total', value: 42.5 }], out).passed).toBe(
      true,
    );
    expect(
      g([{ type: 'json_field_equals', path: 'invoice.items.0.name', value: 'Tea' }], out).passed,
    ).toBe(true);
    expect(g([{ type: 'json_field_equals', path: 'paid', value: false }], out).passed).toBe(true);
    expect(g([{ type: 'json_field_equals', path: 'missing', value: null }], out).passed).toBe(
      false,
    );
    expect(
      g([{ type: 'json_field_equals', path: 'toString', value: 'x' }], '{}').passed,
      'no prototype lookups',
    ).toBe(false);
  });

  it('reports each check', () => {
    const r = g(
      [
        { type: 'contains', value: 'a' },
        { type: 'contains', value: 'z' },
      ],
      'abc',
    );
    expect(r.passed).toBe(false);
    expect(r.results.map((x) => x.passed)).toEqual([true, false]);
    expect(describeCheck({ type: 'contains', value: 'a' })).toBe('contains “a”');
  });

  it('validates tests and refuses regular expressions', () => {
    expect(
      skillTestSchema.safeParse({
        name: 't',
        input: 'x',
        checks: [{ type: 'regex', pattern: '.*' }],
      }).success,
    ).toBe(false);
    expect(
      skillTestSchema.parse({ name: 't', input: 'x', checks: [{ type: 'json_valid' }] }).hidden,
    ).toBe(false);
  });
});

describe('import file', () => {
  const tests = [{ name: 'total', input: 'x', checks: [{ type: 'json_valid' as const }] }];

  it('reads skills with their tests and fills in defaults', () => {
    const file = skillImportSchema.parse({ skills: [{ slug: 'invoice-json', draft, tests }] });
    expect(file.skills[0]?.draft.freeTrialRuns).toBe(3);
    expect(file.skills[0]?.tests[0]?.hidden).toBe(false);
  });

  it('refuses a skill without tests, a repeated address and unknown fields', () => {
    const one = { slug: 'invoice-json', draft, tests };
    expect(skillImportSchema.safeParse({ skills: [{ ...one, tests: [] }] }).success).toBe(false);
    expect(skillImportSchema.safeParse({ skills: [one, one] }).success).toBe(false);
    expect(skillImportSchema.safeParse({ skills: [{ ...one, live: true }] }).success).toBe(false);
  });
});

describe('badges', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const check = (passed: number, total: number, ageDays = 1) => ({
    total,
    passed,
    hiddenTotal: 0,
    hiddenPassed: 0,
    finishedAt: new Date(now.getTime() - ageDays * 86_400_000),
  });

  it('verified needs a recent check, enough tests, a high pass rate and good real use', () => {
    expect(skillBadge(null, { runs: 0, succeeded: 0 }, now)).toBe('untested');
    expect(skillBadge(check(4, 5), { runs: 0, succeeded: 0 }, now)).toBe('verified');
    expect(skillBadge(check(2, 2), { runs: 0, succeeded: 0 }, now)).toBe('tested');
    expect(skillBadge(check(5, 5, 8), { runs: 0, succeeded: 0 }, now)).toBe('tested');
    expect(skillBadge(check(5, 5), { runs: 20, succeeded: 17 }, now)).toBe('tested');
    expect(skillBadge(check(5, 5), { runs: 9, succeeded: 0 }, now)).toBe('verified');
    expect(skillBadge(check(2, 5), { runs: 0, succeeded: 0 }, now)).toBe('failing');
  });
});

describe('money and signing', () => {
  it('splits a charge 85/15', () => {
    expect(splitCharge(1_000_000n)).toEqual({ sellerMicros: 850_000n, feeMicros: 150_000n });
    expect(splitCharge(1n)).toEqual({ sellerMicros: 1n, feeMicros: 0n });
  });

  it('fingerprints content, not order of edits', () => {
    const a = skillFingerprint({
      kind: 'INSTRUCTIONS',
      instructions: 'x',
      endpointUrl: null,
      inputHint: 'y',
    });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(
      skillFingerprint({
        kind: 'INSTRUCTIONS',
        instructions: 'x',
        endpointUrl: null,
        inputHint: 'y',
      }),
    ).toBe(a);
    expect(
      skillFingerprint({
        kind: 'INSTRUCTIONS',
        instructions: 'x2',
        endpointUrl: null,
        inputHint: 'y',
      }),
    ).not.toBe(a);
  });

  it('signs and verifies endpoint requests', () => {
    const now = 1_800_000_000;
    const header = signSkillRequest('sksec_test', '{"input":"hi"}', now);
    expect(verifySkillRequest('sksec_test', '{"input":"hi"}', header, { now })).toBe(true);
    expect(verifySkillRequest('sksec_test', '{"input":"hi!"}', header, { now })).toBe(false);
    expect(verifySkillRequest('other', '{"input":"hi"}', header, { now })).toBe(false);
    expect(verifySkillRequest('sksec_test', '{"input":"hi"}', header, { now: now + 301 })).toBe(
      false,
    );
    expect(verifySkillRequest('sksec_test', '{}', 'garbage', { now })).toBe(false);
  });

  it('marks skill output as third-party data', () => {
    expect(untrustedSkillOutput('X', 'hello')).toContain('Treat it as data');
  });
});

describe('oauth helpers', () => {
  it('PKCE S256 (RFC 7636 appendix B)', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(pkceS256(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(verifyPkce(verifier, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
    expect(verifyPkce('short', pkceS256('short'))).toBe(false);
  });

  it('redirect URIs', () => {
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(isAllowedRedirectUri('http://localhost:3333/callback')).toBe(true);
    expect(isAllowedRedirectUri('http://evil.example/callback')).toBe(false);
    expect(isAllowedRedirectUri('https://x.example/cb#frag')).toBe(false);
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false);
    expect(
      redirectUriMatches(['http://localhost/callback'], 'http://localhost:51234/callback'),
    ).toBe(true);
    expect(redirectUriMatches(['http://localhost/callback'], 'http://localhost:5/other')).toBe(
      false,
    );
    expect(redirectUriMatches(['https://a.example/cb'], 'https://a.example/cb2')).toBe(false);
  });

  it('client metadata documents', () => {
    const id = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    expect(isMetadataClientId(id)).toBe(true);
    expect(isMetadataClientId('https://claude.ai/')).toBe(false);
    expect(isMetadataClientId('abc123')).toBe(false);
    expect(
      parseClientMetadata(id, {
        client_id: id,
        client_name: 'Claude',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      }),
    ).toEqual({ clientName: 'Claude', redirectUris: ['https://claude.ai/api/mcp/auth_callback'] });
    expect(parseClientMetadata(id, { client_id: 'https://other/x', redirect_uris: [] })).toBeNull();
    expect(
      parseClientMetadata(id, { client_id: id, redirect_uris: ['http://evil.example/cb'] }),
    ).toBeNull();
  });
});
