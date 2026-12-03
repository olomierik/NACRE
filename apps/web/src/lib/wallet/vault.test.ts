import { describe, expect, it } from 'vitest';
import { DEFAULT_KDF, WrongPasswordError, createVault, openVault } from './vault';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FAST = { N: 2 ** 10, r: 8, p: 1 }; // tests only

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
    expect(await openVault(v, 'correct horse battery')).toBe(PHRASE);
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
});
