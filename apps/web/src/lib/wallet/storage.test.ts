import 'fake-indexeddb/auto';
import { RECEIVE } from '@nacre/wallet-core';
import { createWalletSession } from '@nacre/wallet-app';
import { beforeEach, describe, expect, it } from 'vitest';
import { walletStorage } from './storage';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'a long test password';

// The session logic is tested in @nacre/wallet-app; this checks it over IndexedDB.
// The real KDF (scrypt N=2^17) is slow; tests use a small one.
const session = createWalletSession({ storage: walletStorage, kdf: { N: 2 ** 10, r: 8, p: 1 } });

beforeEach(async () => {
  await session.remove();
});

describe('IndexedDB wallet storage', () => {
  it('stores only the encrypted vault and non-secret settings', async () => {
    await session.create(PHRASE, PASSWORD, 'regtest');
    const vault = await walletStorage.get('vault');
    expect(vault?.network).toBe('regtest');
    expect(JSON.stringify(vault)).not.toContain('abandon');
    expect(await walletStorage.get('meta')).toEqual({
      network: 'regtest',
      addressBook: [],
      largeSendLimitGrains: null,
      recentRecipients: [],
    });
  });

  it('survives a lock and unlocks from what was stored', async () => {
    await session.create(PHRASE, PASSWORD, 'regtest');
    const first = session.address(RECEIVE, 0).address;
    session.lock();
    await session.load();
    expect(session.getStatus()).toEqual({ state: 'locked', network: 'regtest' });
    await session.unlock(PASSWORD);
    expect(session.address(RECEIVE, 0).address).toBe(first);
  });

  it('clears everything on remove', async () => {
    await session.create(PHRASE, PASSWORD, 'regtest');
    await session.remove();
    expect(await walletStorage.get('vault')).toBeNull();
    expect(await walletStorage.get('meta')).toBeNull();
  });
});
