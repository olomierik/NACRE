import { describe, expect, it } from 'vitest';
import {
  WalletError,
  createMnemonic,
  isValidMnemonic,
  mnemonicToSeed,
  normalizeMnemonic,
} from '../src/index.js';

const TEST =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('mnemonics', () => {
  it('creates 12 words by default (like the official wallet) or 24', () => {
    const m12 = createMnemonic();
    expect(m12.split(' ')).toHaveLength(12);
    expect(isValidMnemonic(m12)).toBe(true);
    const m24 = createMnemonic(24);
    expect(m24.split(' ')).toHaveLength(24);
    expect(isValidMnemonic(m24)).toBe(true);
    expect(createMnemonic()).not.toBe(m12);
  });

  it('tolerates messy pasting', () => {
    const messy = `  ${TEST.toUpperCase().replaceAll(' ', ' \n\t ')}  `;
    expect(normalizeMnemonic(messy)).toBe(TEST);
    expect(isValidMnemonic(messy)).toBe(true);
    expect(mnemonicToSeed(messy)).toEqual(mnemonicToSeed(TEST));
  });

  it('rejects a bad checksum or unknown word without echoing the phrase', () => {
    const wrong = TEST.replace(/about$/, 'abandon');
    expect(isValidMnemonic(wrong)).toBe(false);
    expect(isValidMnemonic('hello world')).toBe(false);
    try {
      mnemonicToSeed(wrong);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(WalletError);
      expect((e as WalletError).code).toBe('invalid_mnemonic');
      expect((e as Error).message).not.toContain('abandon');
    }
  });
});
