import { describe, expect, it } from 'vitest';
import {
  NOT_NATIVE_PEARL_WARNING,
  foreignTokenWarning,
  isFeeHigh,
  isLargeSend,
  networkBanner,
  poisoningMatch,
  splitForComparison,
  validateRecipient,
} from './guards.js';

const MAIN = 'prl1pr6yuq8u2r95wjzzgpdy8cpnncpl7l8zgy6x5q0367pnc53s2famqg7pt74';
const REG = 'rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55';

describe('rule 1: address checksum, network prefix and named wrong formats', () => {
  it('accepts a valid Pearl address', () => {
    expect(validateRecipient(MAIN, 'mainnet')).toMatchObject({ ok: true });
  });
  it('names Ethereum, Bitcoin, Tron and Solana addresses', () => {
    const msg = (a: string) => {
      const c = validateRecipient(a, 'mainnet');
      return c.ok ? '' : c.message;
    };
    expect(msg('0x52908400098527886E0F7030069857D2E4169EE7')).toBe(
      'This looks like an Ethereum address (0x…). Pearl uses addresses starting with prl1…',
    );
    expect(msg('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')).toMatch(
      /Bitcoin/,
    );
    expect(msg('TJRabPrwbZy45sbavfcjinPJC18kjpRTv8')).toMatch(/Tron/);
    expect(msg('7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV')).toMatch(/Solana/);
  });
  it('catches a typo through the checksum', () => {
    expect(validateRecipient(`${MAIN.slice(0, -1)}q`, 'mainnet')).toMatchObject({
      problem: 'bad_checksum',
    });
  });
});

describe('rule 2: WPRL and other “PRL” tokens are not native Pearl', () => {
  it('warns when the address belongs to a chain with look-alike tokens', () => {
    expect(
      foreignTokenWarning(
        validateRecipient('0x52908400098527886E0F7030069857D2E4169EE7', 'mainnet'),
      ),
    ).toBe(NOT_NATIVE_PEARL_WARNING);
    expect(
      foreignTokenWarning(
        validateRecipient('7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV', 'mainnet'),
      ),
    ).toBe(NOT_NATIVE_PEARL_WARNING);
    expect(NOT_NATIVE_PEARL_WARNING).toMatch(/WPRL.*Ethereum.*Perle.*Solana.*Oyster Pearl/s);
  });
  it('says nothing for valid or merely mistyped Pearl addresses', () => {
    expect(foreignTokenWarning(validateRecipient(MAIN, 'mainnet'))).toBeNull();
    expect(foreignTokenWarning(validateRecipient(`${MAIN.slice(0, -1)}q`, 'mainnet'))).toBeNull();
  });
});

describe('rule 3: address-poisoning guard', () => {
  it('flags an address that matches a known one at both ends but differs in the middle', () => {
    // Poisoners grind addresses until the visible start and end match one you use.
    const fake = `${MAIN.slice(0, 9)}zzzzzzzz${MAIN.slice(17)}`;
    expect(poisoningMatch(fake, [REG, MAIN], 'mainnet')).toBe(MAIN);
    expect(poisoningMatch(fake.toUpperCase(), [MAIN], 'mainnet')).toBe(MAIN);
  });
  it('is quiet for the exact known address or unrelated ones', () => {
    expect(poisoningMatch(MAIN, [MAIN], 'mainnet')).toBeNull();
    expect(poisoningMatch(MAIN.toUpperCase(), [MAIN], 'mainnet')).toBeNull();
    expect(poisoningMatch(MAIN, [REG], 'mainnet')).toBeNull();
    expect(poisoningMatch('prl1pq', [MAIN], 'mainnet')).toBeNull();
  });
});

describe('rule 4: clipboard check shows the full address with the middle emphasised', () => {
  it('splits into start, middle, end', () => {
    const [a, b, c] = splitForComparison(MAIN);
    expect(a + b + c).toBe(MAIN);
    expect(a).toBe(MAIN.slice(0, 8));
    expect(c).toBe(MAIN.slice(-8));
    expect(b.length).toBe(MAIN.length - 16);
    expect(splitForComparison('short')).toEqual(['short', '', '']);
  });
});

describe('rule 5: large sends need an extra confirmation', () => {
  it('triggers above 25% of the balance', () => {
    expect(isLargeSend(25n, 100n, null)).toBe(false);
    expect(isLargeSend(26n, 100n, null)).toBe(true);
    expect(isLargeSend(5n, 0n, null)).toBe(false);
  });
  it('triggers above the user’s own limit', () => {
    expect(isLargeSend(11n, 1_000n, 10n)).toBe(true);
    expect(isLargeSend(10n, 1_000n, 10n)).toBe(false);
  });
});

describe('rule 6: fee sanity', () => {
  it('blocks fees above 10% of the amount unless confirmed', () => {
    expect(isFeeHigh(10n, 100n)).toBe(false);
    expect(isFeeHigh(11n, 100n)).toBe(true);
  });
});

describe('rule 7: test networks look different and refuse mainnet addresses', () => {
  it('shows an orange banner on test networks only', () => {
    expect(networkBanner('mainnet')).toBeNull();
    for (const n of ['testnet', 'testnet2', 'regtest'] as const) {
      expect(networkBanner(n)).toMatchObject({ tone: 'orange' });
    }
  });
  it('refuses mainnet addresses in a test wallet (and the reverse)', () => {
    expect(validateRecipient(MAIN, 'regtest')).toMatchObject({
      ok: false,
      problem: 'wrong_network',
    });
    expect(validateRecipient(REG, 'mainnet')).toMatchObject({
      ok: false,
      problem: 'wrong_network',
    });
  });
});
