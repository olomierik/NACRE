import { gcm } from '@noble/ciphers/aes.js';
import { bytesToUtf8, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { base64 } from '@scure/base';
import { normalizeMnemonic, type PearlNetwork } from '@nacre/wallet-core';

/**
 * The encrypted vault (docs/WALLET.md "Vault encryption"): password → scrypt
 * (N=2^17, r=8, p=1, random 16-byte salt) → 32-byte key → AES-256-GCM (random 12-byte IV)
 * over the recovery phrase. The version, network and KDF settings are bound in as
 * authenticated data, so an edited record fails to open instead of misbehaving.
 *
 * Audited libraries only (CLAUDE.md rule 3): `@noble/hashes` scrypt and `@noble/ciphers`
 * AES-GCM, so the same code runs in browsers and in React Native (which has no WebCrypto).
 * Records are byte-compatible with the WebCrypto version used by the web wallet in M9
 * (tested in vault.test.ts). The phrase is the only secret stored; it never leaves the device.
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
  ciphertext: string; // base64 (ciphertext followed by the 16-byte GCM tag)
  createdAt: string;
}

export const DEFAULT_KDF: KdfParams = { N: 2 ** 17, r: 8, p: 1 };
/** Length of the key the password derives (and of the key kept behind biometrics on mobile). */
export const VAULT_KEY_BYTES = 32;

export class WrongPasswordError extends Error {
  override readonly name = 'WrongPasswordError';
  constructor() {
    super('That password is not correct.');
  }
}

/** A stored vault key (mobile biometric unlock) no longer opens the vault. */
export class VaultKeyError extends Error {
  override readonly name = 'VaultKeyError';
  constructor() {
    super('The saved unlock key no longer opens this wallet. Unlock with your password.');
  }
}

export interface KdfOptions {
  /** Called with 0..1 while scrypt runs (it takes seconds on phones). */
  onProgress?: (progress: number) => void;
}

function aad(r: Pick<VaultRecord, 'version' | 'network' | 'kdf' | 'kdfParams'>): Uint8Array {
  return utf8ToBytes(
    JSON.stringify([r.version, r.network, r.kdf, r.kdfParams.N, r.kdfParams.r, r.kdfParams.p]),
  );
}

async function derive(
  password: string,
  salt: Uint8Array,
  params: KdfParams,
  opts: KdfOptions,
): Promise<Uint8Array> {
  return scryptAsync(utf8ToBytes(password.normalize('NFKC')), salt, {
    ...params,
    dkLen: VAULT_KEY_BYTES,
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  });
}

/** Decrypts with a vault key; null when the key (or the record) is wrong. */
function decrypt(record: VaultRecord, key: Uint8Array): string | null {
  let plain: Uint8Array;
  try {
    plain = gcm(key, base64.decode(record.iv), aad(record)).decrypt(
      base64.decode(record.ciphertext),
    );
  } catch {
    return null;
  }
  try {
    return bytesToUtf8(plain);
  } finally {
    plain.fill(0);
  }
}

export async function createVault(
  mnemonic: string,
  password: string,
  network: PearlNetwork,
  kdfParams: KdfParams = DEFAULT_KDF,
  opts: KdfOptions = {},
): Promise<VaultRecord> {
  return (await createVaultWithKey(mnemonic, password, network, kdfParams, opts)).record;
}

/**
 * Like createVault, and also returns the derived vault key so the caller can keep it
 * behind biometrics (mobile). The caller must wipe the key when done.
 */
export async function createVaultWithKey(
  mnemonic: string,
  password: string,
  network: PearlNetwork,
  kdfParams: KdfParams = DEFAULT_KDF,
  opts: KdfOptions = {},
): Promise<{ record: VaultRecord; key: Uint8Array }> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header = { version: 1 as const, network, kdf: 'scrypt' as const, kdfParams };
  const key = await derive(password, salt, kdfParams, opts);
  const plain = utf8ToBytes(normalizeMnemonic(mnemonic));
  try {
    const ct = gcm(key, iv, aad(header)).encrypt(plain);
    return {
      record: {
        ...header,
        salt: base64.encode(salt),
        iv: base64.encode(iv),
        ciphertext: base64.encode(ct),
        createdAt: new Date().toISOString(),
      },
      key,
    };
  } finally {
    plain.fill(0);
  }
}

/** Derives the vault key from the password and checks that it opens the vault. */
export async function deriveVaultKey(
  record: VaultRecord,
  password: string,
  opts: KdfOptions = {},
): Promise<Uint8Array> {
  const key = await derive(password, base64.decode(record.salt), record.kdfParams, opts);
  if (decrypt(record, key) === null) {
    key.fill(0);
    throw new WrongPasswordError();
  }
  return key;
}

/** Decrypts the recovery phrase. Throws WrongPasswordError for a wrong password or an altered record. */
export async function openVault(
  record: VaultRecord,
  password: string,
  opts: KdfOptions = {},
): Promise<string> {
  const key = await derive(password, base64.decode(record.salt), record.kdfParams, opts);
  try {
    const phrase = decrypt(record, key);
    if (phrase === null) throw new WrongPasswordError();
    return phrase;
  } finally {
    key.fill(0);
  }
}

/** Decrypts the recovery phrase with a vault key (mobile biometric unlock). */
export function openVaultWithKey(record: VaultRecord, key: Uint8Array): string {
  if (key.length !== VAULT_KEY_BYTES) throw new VaultKeyError();
  const phrase = decrypt(record, key);
  if (phrase === null) throw new VaultKeyError();
  return phrase;
}

/** Basic shape check for a record read back from storage. */
export function isVaultRecord(v: unknown): v is VaultRecord {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const k = r.kdfParams as Record<string, unknown> | undefined;
  return (
    r.version === 1 &&
    typeof r.network === 'string' &&
    r.kdf === 'scrypt' &&
    !!k &&
    typeof k.N === 'number' &&
    typeof k.r === 'number' &&
    typeof k.p === 'number' &&
    typeof r.salt === 'string' &&
    typeof r.iv === 'string' &&
    typeof r.ciphertext === 'string'
  );
}
