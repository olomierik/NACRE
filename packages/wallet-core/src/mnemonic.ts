import {
  generateMnemonic as bip39Generate,
  mnemonicToSeedSync,
  validateMnemonic,
} from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { WalletError } from './errors.js';

/**
 * BIP-39 as the official wallet uses it (pearl@88b0d21 wallet/walletsetup.go): new wallets
 * get 12 words (128-bit entropy); import accepts any valid English BIP-39 phrase; the seed
 * uses an EMPTY passphrase, so a phrase restores the same wallet in Pearl's own app.
 */
export type MnemonicLength = 12 | 24;

export function createMnemonic(words: MnemonicLength = 12): string {
  return bip39Generate(wordlist, words === 24 ? 256 : 128);
}

/** Lower-case, single spaces, trimmed: what users paste is rarely tidy. */
export function normalizeMnemonic(input: string): string {
  return input.trim().toLowerCase().split(/\s+/).join(' ');
}

export function isValidMnemonic(input: string): boolean {
  return validateMnemonic(normalizeMnemonic(input), wordlist);
}

/** 64-byte BIP-32 seed. Throws `invalid_mnemonic` (without echoing the phrase). */
export function mnemonicToSeed(input: string): Uint8Array {
  const mnemonic = normalizeMnemonic(input);
  if (!validateMnemonic(mnemonic, wordlist)) {
    throw new WalletError(
      'invalid_mnemonic',
      'That recovery phrase is not valid. Check each word and the word order.',
    );
  }
  return mnemonicToSeedSync(mnemonic, '');
}
