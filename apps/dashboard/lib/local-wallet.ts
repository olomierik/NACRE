/**
 * The retired built-in AetherPay wallet (no new ones are created; passkey wallets replaced
 * it). Existing users can still unlock it to sign in and move their funds. It is a standard
 * BIP-39 recovery phrase created in this browser
 * (viem's generateMnemonic / mnemonicToAccount, i.e. @scure/bip39 + @scure/bip32, path
 * m/44'/60'/0'/0/0). The phrase is encrypted with the user's password before it is stored
 * in this browser (WebCrypto PBKDF2-SHA256, 600 000 iterations, then AES-256-GCM) and is
 * never sent anywhere. Losing both the password and the phrase loses the wallet.
 */
import { mnemonicToAccount, type HDAccount } from 'viem/accounts';

const KEY = 'aetherpay.wallet.v1';
const ITERATIONS = 600_000;

interface Stored {
  v: 1;
  address: string;
  salt: string;
  iv: string;
  ct: string;
}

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
      unb64(s.ct),
    );
    phrase = new TextDecoder().decode(pt);
  } catch {
    throw new Error('Wrong password');
  }
  return mnemonicToAccount(phrase);
}

export function forgetWallet(): void {
  localStorage.removeItem(KEY);
}
