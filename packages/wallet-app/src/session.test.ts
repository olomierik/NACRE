import { RECEIVE } from '@nacre/wallet-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WalletSchema, WalletStorage } from './meta.js';
import { AUTO_LOCK_MS, createWalletSession } from './session.js';
import { VaultKeyError } from './vault.js';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'a long test password';

function memoryStorage(): WalletStorage & { data: Partial<WalletSchema> } {
  const data: Partial<WalletSchema> = {};
  return {
    data,
    get: (k) => Promise.resolve(data[k] ?? null),
    set: (k, v) => {
      data[k] = v;
      return Promise.resolve();
    },
    clear: () => {
      delete data.vault;
      delete data.meta;
      return Promise.resolve();
    },
  };
}

let storage: ReturnType<typeof memoryStorage>;
let session: ReturnType<typeof createWalletSession>;
beforeEach(() => {
  storage = memoryStorage();
  // The real KDF (scrypt N=2^17) is slow; tests use a small one.
  session = createWalletSession({ storage, kdf: { N: 2 ** 10, r: 8, p: 1 } });
});
afterEach(() => {
  session.lock();
  vi.useRealTimers();
});

describe('wallet session', () => {
  it('stores only the encrypted vault and non-secret settings', async () => {
    expect(await session.create(PHRASE, PASSWORD, 'regtest')).toBeNull();
    expect(storage.data.vault?.network).toBe('regtest');
    expect(JSON.stringify(storage.data)).not.toContain('abandon');
    expect(storage.data.meta).toEqual({
      network: 'regtest',
      addressBook: [],
      largeSendLimitGrains: null,
      recentRecipients: [],
    });
  });

  it('starts with no wallet, then creates, locks and unlocks one', async () => {
    expect(session.getStatus()).toEqual({ state: 'loading' });
    await session.load();
    expect(session.getStatus()).toEqual({ state: 'none' });

    await session.create(PHRASE, PASSWORD, 'regtest');
    expect(session.getStatus()).toEqual({ state: 'unlocked', network: 'regtest' });
    const first = session.address(RECEIVE, 0).address;
    expect(first).toMatch(/^rprl1z/); // P2MR by default
    expect(session.address(RECEIVE, 0, 'taproot').address).toMatch(/^rprl1p/);
    await session.load(); // no-op while unlocked
    expect(session.getStatus().state).toBe('unlocked');

    session.lock();
    expect(session.getStatus()).toEqual({ state: 'locked', network: 'regtest' });
    expect(() => session.address(RECEIVE, 0)).toThrow(/locked/);
    await session.load();
    expect(session.getStatus().state).toBe('locked');

    await expect(session.unlock('wrong password!!')).rejects.toThrow();
    await session.unlock(PASSWORD);
    expect(session.address(RECEIVE, 0).address).toBe(first);
  });

  it('keeps an existing address book when a wallet is re-imported', async () => {
    await storage.set('meta', {
      network: 'regtest',
      addressBook: [{ address: 'x', label: 'y' }],
      largeSendLimitGrains: null,
      recentRecipients: [],
    });
    await session.create(PHRASE, PASSWORD, 'regtest');
    expect(storage.data.meta?.addressBook).toHaveLength(1);
  });

  it('refuses an invalid phrase without storing anything', async () => {
    await expect(session.create('not a real phrase', PASSWORD, 'regtest')).rejects.toThrow();
    expect(storage.data.vault).toBeUndefined();
  });

  it('does not unlock when the vault cannot be saved', async () => {
    storage.set = () => Promise.reject(new Error('disk full'));
    await expect(session.create(PHRASE, PASSWORD, 'regtest')).rejects.toThrow('disk full');
    expect(session.getStatus().state).toBe('loading');
  });

  it('re-checks the password before sending', async () => {
    await session.create(PHRASE, PASSWORD, 'regtest');
    await expect(session.confirmPassword('nope nope nope')).rejects.toThrow();
    await expect(session.confirmPassword(PASSWORD)).resolves.toBeUndefined();
  });

  it('hands out the vault key for biometric unlock and accepts it back', async () => {
    const key = await session.create(PHRASE, PASSWORD, 'regtest', { withKey: true });
    expect(key).toHaveLength(32);
    if (!key) throw new Error('no key');
    const first = session.address(RECEIVE, 0).address;
    session.lock();
    await session.unlockWithKey(key);
    expect(session.address(RECEIVE, 0).address).toBe(first);
    await expect(session.confirmKey(key)).resolves.toBeUndefined();
    expect(await session.vaultKey(PASSWORD)).toEqual(key);
    await expect(session.vaultKey('wrong password!!')).rejects.toThrow();
    session.lock();
    await expect(session.unlockWithKey(new Uint8Array(32))).rejects.toBeInstanceOf(VaultKeyError);
    expect(session.getStatus().state).toBe('locked');
  });

  it('locks itself after 5 minutes without activity', async () => {
    await session.create(PHRASE, PASSWORD, 'regtest');
    vi.useFakeTimers();
    session.touch();
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1000);
    session.touch(); // activity resets the timer
    vi.advanceTimersByTime(AUTO_LOCK_MS - 1000);
    expect(session.getStatus().state).toBe('unlocked');
    vi.advanceTimersByTime(2000);
    expect(session.getStatus().state).toBe('locked');
    session.touch(); // no-op while locked
  });

  it('notifies subscribers and forgets the wallet on remove', async () => {
    const seen: string[] = [];
    const off = session.subscribe(() => seen.push(session.getStatus().state));
    await session.create(PHRASE, PASSWORD, 'regtest');
    await session.remove();
    off();
    expect(seen).toEqual(['unlocked', 'locked', 'none']);
    await expect(session.unlock(PASSWORD)).rejects.toThrow(/No wallet/);
  });
});
