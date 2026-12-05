import { scryptAsync } from '@noble/hashes/scrypt.js';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KDF,
  VaultKeyError,
  WrongPasswordError,
  createVault,
  createVaultWithKey,
  deriveVaultKey,
  isVaultRecord,
  openVault,
  openVaultWithKey,
  type KdfParams,
  type VaultRecord,
} from './vault.js';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FAST: KdfParams = { N: 2 ** 10, r: 8, p: 1 }; // tests only
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aadOf = (r: Pick<VaultRecord, 'version' | 'network' | 'kdf' | 'kdfParams'>) =>
  new TextEncoder().encode(
    JSON.stringify([r.version, r.network, r.kdf, r.kdfParams.N, r.kdfParams.r, r.kdfParams.p]),
  );

/** The M9 web wallet's WebCrypto implementation, kept here to prove records stay compatible. */
async function webCryptoKey(password: string, salt: Uint8Array, p: KdfParams) {
  const raw = await scryptAsync(password.normalize('NFKC'), salt, { ...p, dkLen: 32 });
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function webCryptoCreate(mnemonic: string, password: string): Promise<VaultRecord> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = {
    version: 1 as const,
    network: 'mainnet' as const,
    kdf: 'scrypt' as const,
    kdfParams: FAST,
  };
  const key = await webCryptoKey(password, salt, FAST);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aadOf(header) },
    key,
    new TextEncoder().encode(mnemonic),
  );
  return {
    ...header,
    salt: b64(salt),
    iv: b64(iv),
    ciphertext: b64(new Uint8Array(ct)),
    createdAt: '',
  };
}
async function webCryptoOpen(r: VaultRecord, password: string): Promise<string> {
  const key = await webCryptoKey(password, unb64(r.salt), r.kdfParams);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(r.iv), additionalData: aadOf(r) },
    key,
    unb64(r.ciphertext),
  );
  return new TextDecoder().decode(plain);
}

describe('vault', () => {
  it('uses the KDF settings from WALLET.md by default', () => {
    expect(DEFAULT_KDF).toEqual({ N: 131072, r: 8, p: 1 });
  });

  it('round-trips the phrase and stores nothing readable', async () => {
    const v = await createVault(
      `  ${PHRASE.toUpperCase()} `,
      'correct horse battery',
      'mainnet',
      FAST,
    );
    expect(v).toMatchObject({ version: 1, network: 'mainnet', kdf: 'scrypt', kdfParams: FAST });
    expect(atob(v.salt)).toHaveLength(16);
    expect(atob(v.iv)).toHaveLength(12);
    expect(JSON.stringify(v)).not.toMatch(/abandon|about/i);
    expect(isVaultRecord(v)).toBe(true);
    expect(await openVault(v, 'correct horse battery')).toBe(PHRASE);
  });

  it('opens vaults made by the M9 WebCrypto code, and the other way round', async () => {
    const old = await webCryptoCreate(PHRASE, 'pässwörd');
    expect(await openVault(old, 'pässwörd')).toBe(PHRASE);
    const fresh = await createVault(PHRASE, 'pässwörd', 'mainnet', FAST);
    expect(await webCryptoOpen(fresh, 'pässwörd')).toBe(PHRASE);
  });

  it('uses a fresh salt and IV every time', async () => {
    const a = await createVault(PHRASE, 'pw-1234567890', 'mainnet', FAST);
    const b = await createVault(PHRASE, 'pw-1234567890', 'mainnet', FAST);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('rejects a wrong password', async () => {
    const v = await createVault(PHRASE, 'right password!', 'mainnet', FAST);
    await expect(openVault(v, 'wrong password!')).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(deriveVaultKey(v, 'wrong password!')).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it('refuses a record whose network or KDF settings were edited', async () => {
    const v = await createVault(PHRASE, 'right password!', 'mainnet', FAST);
    await expect(openVault({ ...v, network: 'regtest' }, 'right password!')).rejects.toBeInstanceOf(
      WrongPasswordError,
    );
    await expect(
      openVault({ ...v, kdfParams: { ...FAST, p: 2 } }, 'right password!'),
    ).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it('opens with the vault key (biometric unlock) and refuses any other key', async () => {
    const progress: number[] = [];
    const { record, key } = await createVaultWithKey(PHRASE, 'right password!', 'mainnet', FAST, {
      onProgress: (p) => progress.push(p),
    });
    expect(progress.length).toBeGreaterThan(0);
    expect(key).toHaveLength(32);
    expect(openVaultWithKey(record, key)).toBe(PHRASE);
    const again = await deriveVaultKey(record, 'right password!');
    expect(again).toEqual(key);
    const wrong = key.slice();
    wrong[0] = (wrong[0] ?? 0) ^ 1;
    expect(() => openVaultWithKey(record, wrong)).toThrow(VaultKeyError);
    expect(() => openVaultWithKey(record, key.slice(0, 16))).toThrow(VaultKeyError);
    // A new vault (new salt) does not open with the old key.
    const other = await createVault(PHRASE, 'right password!', 'mainnet', FAST);
    expect(() => openVaultWithKey(other, key)).toThrow(VaultKeyError);
  });

  it('recognises stored records', () => {
    expect(isVaultRecord(null)).toBe(false);
    expect(isVaultRecord({ version: 2 })).toBe(false);
    expect(
      isVaultRecord({
        version: 1,
        network: 'mainnet',
        kdf: 'scrypt',
        kdfParams: FAST,
        salt: '',
        iv: '',
      }),
    ).toBe(false);
  });
});
