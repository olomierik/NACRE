import { scryptAsync } from '@noble/hashes/scrypt.js';
import { normalizeMnemonic, type PearlNetwork } from '@nacre/wallet-core';

/**
 * The encrypted vault (docs/WALLET.md "Vault encryption"): password → scrypt
 * (N=2^17, r=8, p=1, random 16-byte salt) → 32-byte key → AES-256-GCM (WebCrypto, random
 * 12-byte IV) over the recovery phrase. The version, network and KDF settings are bound in
 * as authenticated data, so an edited record fails to open instead of misbehaving.
 * The phrase is the only secret stored; it never leaves this device.
 */
export interface KdfParams {
  N: number;
  r: number;
  p: number;
}

export interface VaultRecord {
  version: 1;
  network: PearlNetwork;
  kdf: 'scrypt';
  kdfParams: KdfParams;
  salt: string; // base64
  iv: string; // base64
  ciphertext: string; // base64
  createdAt: string;
}

export const DEFAULT_KDF: KdfParams = { N: 2 ** 17, r: 8, p: 1 };

export class WrongPasswordError extends Error {
  override readonly name = 'WrongPasswordError';
  constructor() {
    super('That password is not correct.');
  }
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function aad(
  r: Pick<VaultRecord, 'version' | 'network' | 'kdf' | 'kdfParams'>,
): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify([r.version, r.network, r.kdf, r.kdfParams.N, r.kdfParams.r, r.kdfParams.p]),
  );
}

async function deriveKey(
  password: string,
  salt: Uint8Array,
  params: KdfParams,
): Promise<CryptoKey> {
  const raw = await scryptAsync(password.normalize('NFKC'), salt, { ...params, dkLen: 32 });
  try {
    // Non-extractable: script running later can use the key but never read it out.
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    raw.fill(0);
  }
}

export async function createVault(
  mnemonic: string,
  password: string,
  network: PearlNetwork,
  kdfParams: KdfParams = DEFAULT_KDF,
): Promise<VaultRecord> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = { version: 1 as const, network, kdf: 'scrypt' as const, kdfParams };
  const key = await deriveKey(password, salt, kdfParams);
  const plain = new TextEncoder().encode(normalizeMnemonic(mnemonic));
  try {
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(header) },
      key,
      plain,
    );
    return {
      ...header,
      salt: b64(salt),
      iv: b64(iv),
      ciphertext: b64(new Uint8Array(ct)),
      createdAt: new Date().toISOString(),
    };
  } finally {
    plain.fill(0);
  }
}

/** Decrypts the recovery phrase. Throws WrongPasswordError for a wrong password or an altered record. */
export async function openVault(record: VaultRecord, password: string): Promise<string> {
  const key = await deriveKey(password, unb64(record.salt), record.kdfParams);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(record.iv), additionalData: aad(record) },
      key,
      unb64(record.ciphertext),
    );
  } catch {
    throw new WrongPasswordError();
  }
  const bytes = new Uint8Array(plain);
  try {
    return new TextDecoder().decode(bytes);
  } finally {
    bytes.fill(0);
  }
}
