import { createWalletSession } from '@nacre/wallet-app';
import { describe, expect, it } from 'vitest';
import { FLAG_ITEM, KEY_ITEM, createBiometricUnlock } from './biometric';
import { createDeviceStorage } from './device-storage';
import { memoryFile, memorySecure } from './memory-secure.test-util';

const PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PASSWORD = 'a long test password';
const KEY_OPTIONS = { requireAuthentication: true, keychainAccessible: 3 };

function setup(canUse = () => true) {
  const secure = memorySecure();
  const bio = createBiometricUnlock({ secure, canUse, keyOptions: KEY_OPTIONS, flagOptions: {} });
  const storage = createDeviceStorage({ secure, metaFile: memoryFile(), vaultOptions: {} });
  const session = createWalletSession({ storage, kdf: { N: 2 ** 10, r: 8, p: 1 } });
  return { secure, bio, session };
}

describe('biometric unlock', () => {
  it('keeps the vault key behind biometrics and unlocks with it', async () => {
    const { secure, bio, session } = setup();
    expect(await bio.isEnabled()).toBe(false);
    const key = await session.create(PHRASE, PASSWORD, 'regtest', { withKey: true });
    if (!key) throw new Error('no key');
    await bio.enable(key);
    key.fill(0);
    expect(await bio.isEnabled()).toBe(true);
    expect(secure.items.get(KEY_ITEM)?.options).toEqual(KEY_OPTIONS);
    expect(secure.items.get(FLAG_ITEM)?.value).toBe('1');

    session.lock();
    const read = await bio.read('Unlock your wallet');
    expect(read.kind).toBe('key');
    if (read.kind !== 'key') return;
    await session.unlockWithKey(read.key);
    expect(session.getStatus().state).toBe('unlocked');
  });

  it('turns itself off when biometrics changed (the item reads as null)', async () => {
    const { secure, bio, session } = setup();
    await bio.enable(
      (await session.create(PHRASE, PASSWORD, 'regtest', { withKey: true })) ?? new Uint8Array(),
    );
    secure.items.delete(KEY_ITEM); // what the OS does on a biometric change
    expect(await bio.read('Unlock')).toEqual({ kind: 'gone' });
    expect(await bio.isEnabled()).toBe(false);
    // The password still works, and re-enabling stores a fresh item.
    session.lock();
    await session.unlock(PASSWORD);
    await bio.enable(await session.vaultKey(PASSWORD));
    expect((await bio.read('Unlock')).kind).toBe('key');
  });

  it('treats a cancelled prompt as cancelled, and garbage as gone', async () => {
    const { secure, bio } = setup();
    await bio.enable(new Uint8Array(32).fill(7));
    const failing = { ...secure, getItemAsync: () => Promise.reject(new Error('User canceled')) };
    const bio2 = createBiometricUnlock({
      secure: failing,
      canUse: () => true,
      keyOptions: {},
      flagOptions: {},
    });
    expect(await bio2.read('Unlock')).toEqual({ kind: 'cancelled' });
    expect(await bio.isEnabled()).toBe(true);
    await secure.setItemAsync(KEY_ITEM, '!!!');
    expect(await bio.read('Unlock')).toEqual({ kind: 'gone' });
    await bio.enable(new Uint8Array(32));
    await secure.setItemAsync(KEY_ITEM, 'AAAA');
    expect(await bio.read('Unlock')).toEqual({ kind: 'gone' });
    await expect(bio.enable(new Uint8Array(16))).rejects.toThrow(/Invalid/);
  });

  it('reports availability without throwing', () => {
    expect(setup(() => true).bio.available()).toBe(true);
    expect(setup(() => false).bio.available()).toBe(false);
    expect(
      setup(() => {
        throw new Error('no hardware');
      }).bio.available(),
    ).toBe(false);
  });
});
