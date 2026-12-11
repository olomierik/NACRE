/**
 * The built-in AetherPay wallet: a standard BIP-39 recovery phrase created in this browser
 * (viem's generateMnemonic / mnemonicToAccount, i.e. @scure/bip39 + @scure/bip32, path
 * m/44'/60'/0'/0/0). The phrase is encrypted with the user's password before it is stored
 * in this browser (WebCrypto PBKDF2-SHA256, 600 000 iterations, then AES-256-GCM) and is
 * never sent anywhere. Losing both the password and the phrase loses the wallet.
 */
import { english, generateMnemonic, mnemonicToAccount, type HDAccount } from 'viem/accounts';

const KEY = 'aetherpay.wallet.v1';
const ITERATIONS = 600_000;

interface Stored {
  v: 1;
  address: string;
  salt: string;
  iv: string;
  ct: string;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function storedWallet(): { address: string } | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<Stored>;
    return s.v === 1 && typeof s.address === 'string' ? { address: s.address } : null;
  } catch {
    return null;
  }
}

export function newRecoveryPhrase(): string {
  return generateMnemonic(english);
}

/** Checks a typed phrase: 12 or 24 known words. Returns the normalized phrase or null. */
export function normalizePhrase(input: string): string | null {
  const words = input.trim().toLowerCase().split(/\s+/);
  if (words.length !== 12 && words.length !== 24) return null;
  if (!words.every((w) => english.includes(w))) return null;
  return words.join(' ');
}

export function accountFor(phrase: string): HDAccount {
  return mnemonicToAccount(phrase);
}

/** Encrypts and stores the phrase in this browser. */
export async function saveWallet(phrase: string, password: string): Promise<string> {
  if (password.length < 8) throw new Error('Use a password of at least 8 characters');
  const address = accountFor(phrase).address;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(phrase)),
  );
  const stored: Stored = { v: 1, address, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
  localStorage.setItem(KEY, JSON.stringify(stored));
  return address;
}

/** Decrypts the stored phrase; throws on a wrong password. */
export async function unlockWallet(password: string): Promise<HDAccount> {
  const raw = localStorage.getItem(KEY);
  if (!raw) throw new Error('No wallet is stored in this browser');
  const s = JSON.parse(raw) as Stored;
  const key = await deriveKey(password, unb64(s.salt));
  let phrase: string;
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(s.iv) as BufferSource },
      key,
      unb64(s.ct) as BufferSource,
    );
    phrase = new TextDecoder().decode(pt);
  } catch {
    throw new Error('Wrong password');
  }
  return accountFor(phrase);
}

export function forgetWallet(): void {
  localStorage.removeItem(KEY);
}
