import 'fake-indexeddb/auto';
import { RECEIVE } from '@nacre/wallet-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_LOCK_MS, walletSession } from './session';
import { walletStorage } from './storage';
import type * as VaultModule from './vault';

// The real KDF (scrypt N=2^17) is slow; tests use a small one.
vi.mock('./vault', async (importOriginal) => {
  const real = await importOriginal<typeof VaultModule>();
  return {
    ...real,
    createVault: (m: string, pw: string, n: Parameters<typeof real.createVault>[2]) =>
      real.createVault(m, pw, n, { N: 2 ** 10, r: 8, p: 1 }),
  };
});

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'a long test password';

beforeEach(async () => {
  await walletSession.remove();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('wallet storage', () => {
  it('stores only the encrypted vault and non-secret settings', async () => {
    await walletSession.create(PHRASE, PASSWORD, 'regtest');
    const vault = await walletStorage.get('vault');
    expect(vault?.network).toBe('regtest');
    expect(JSON.stringify(vault)).not.toContain('abandon');
    expect(await walletStorage.get('meta')).toEqual({
      network: 'regtest',
      addressBook: [],
      largeSendLimitGrains: null,
      recentRecipients: [],
    });
    await walletStorage.clear();
    expect(await walletStorage.get('vault')).toBeNull();
  });
});

describe('wallet session', () => {
  it('starts with no wallet, then creates, locks and unlocks one', async () => {
    await walletSession.load();
    expect(walletSession.getStatus()).toEqual({ state: 'none' });

    await walletSession.create(PHRASE, PASSWORD, 'regtest');
    expect(walletSession.getStatus()).toEqual({ state: 'unlocked', network: 'regtest' });
    const first = walletSession.address(RECEIVE, 0).address;
    expect(first).toMatch(/^rprl1p/);

    walletSession.lock();
    expect(walletSession.getStatus()).toEqual({ state: 'locked', network: 'regtest' });
    expect(() => walletSession.address(RECEIVE, 0)).toThrow(/locked/);
    await walletSession.load();
    expect(walletSession.getStatus().state).toBe('locked');

    await expect(walletSession.unlock('wrong password!!')).rejects.toThrow();
    await walletSession.unlock(PASSWORD);
    expect(walletSession.address(RECEIVE, 0).address).toBe(first);
  });

  it('refuses an invalid phrase without storing anything', async () => {
    await expect(walletSession.create('not a real phrase', PASSWORD, 'regtest')).rejects.toThrow();
    expect(await walletStorage.get('vault')).toBeNull();
  });

  it('re-checks the password before sending', async () => {
    await walletSession.create(PHRASE, PASSWORD, 'regtest');
    await expect(walletSession.confirmPassword('nope nope nope')).rejects.toThrow();
    await expect(walletSession.confirmPassword(PASSWORD)).resolves.toBeUndefined();
  });

  it('locks itself after 5 minutes without activity', async () => {
    await walletSession.create(PHRASE, PASSWORD, 'regtest');
    vi.useFakeTimers();
    walletSession.touch();
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1000);
    walletSession.touch(); // activity resets the timer
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1000);
    expect(walletSession.getStatus().state).toBe('unlocked');
    vi.advanceTimersByTime(2000);
    expect(walletSession.getStatus().state).toBe('locked');
  });

  it('notifies subscribers and forgets the wallet on remove', async () => {
    const seen: string[] = [];
    const off = walletSession.subscribe(() => seen.push(walletSession.getStatus().state));
    await walletSession.create(PHRASE, PASSWORD, 'regtest');
    await walletSession.remove();
    off();
    expect(seen).toEqual(['unlocked', 'locked', 'none']);
    await expect(walletSession.unlock(PASSWORD)).rejects.toThrow(/No wallet/);
  });
});
