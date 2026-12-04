import { createWalletSession, defaultMeta } from '@nacre/wallet-app';
import { RECEIVE } from '@nacre/wallet-core';
import { describe, expect, it } from 'vitest';
import { VAULT_ITEM, createDeviceStorage } from './device-storage';
import { memoryFile, memorySecure } from './memory-secure.test-util';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'a long test password';
const VAULT_OPTIONS = { keychainAccessible: 6 };

function setup() {
  const secure = memorySecure();
  const metaFile = memoryFile();
  const storage = createDeviceStorage({ secure, metaFile, vaultOptions: VAULT_OPTIONS });
  const session = createWalletSession({ storage, kdf: { N: 2 ** 10, r: 8, p: 1 } });
  return { secure, metaFile, storage, session };
}

describe('device storage', () => {
  it('keeps the encrypted vault in secure storage and settings in a file', async () => {
    const { secure, metaFile, session } = setup();
    await session.create(PHRASE, PASSWORD, 'regtest');
    const item = secure.items.get(VAULT_ITEM);
    expect(item?.options).toEqual(VAULT_OPTIONS);
    expect(item?.value).not.toContain('abandon');
    expect(item?.value.length).toBeLessThan(2048); // iOS size limit
    expect(JSON.parse(metaFile.content ?? '')).toEqual(defaultMeta('regtest'));
    expect(metaFile.content).not.toContain('abandon');

    const first = session.address(RECEIVE, 0).address;
    session.lock();
    await session.load();
    await session.unlock(PASSWORD);
    expect(session.address(RECEIVE, 0).address).toBe(first);
  });

  it('removes everything', async () => {
    const { secure, metaFile, storage, session } = setup();
    await session.create(PHRASE, PASSWORD, 'regtest');
    await session.remove();
    expect(secure.items.size).toBe(0);
    expect(metaFile.exists).toBe(false);
    expect(await storage.get('vault')).toBeNull();
    expect(await storage.get('meta')).toBeNull();
    await storage.clear(); // nothing left: still fine
  });

  it('refuses a damaged vault and falls back to default settings for a damaged file', async () => {
    const { secure, metaFile, storage } = setup();
    await secure.setItemAsync(VAULT_ITEM, JSON.stringify({ version: 9 }));
    await expect(storage.get('vault')).rejects.toThrow(/could not be read/);
    await metaFile.write('{not json');
    expect(await storage.get('meta')).toBeNull();
    await metaFile.write(
      JSON.stringify({ ...defaultMeta('regtest'), addressBook: [{ address: 1 }] }),
    );
    expect(await storage.get('meta')).toBeNull();
    const meta = { ...defaultMeta('regtest'), largeSendLimitGrains: '100' };
    await storage.set('meta', meta);
    expect(await storage.get('meta')).toEqual(meta);
  });
});
