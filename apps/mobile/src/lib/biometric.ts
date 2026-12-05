import { base64 } from '@scure/base';
import { VAULT_KEY_BYTES } from '@nacre/wallet-app';
import type { SecureItems } from './device-storage';

/**
 * Biometric unlock (docs/WALLET.md, Phase 4). The 32-byte vault key that the password
 * derives is kept in a secure-store item with `requireAuthentication: true`:
 * - iOS: Keychain item with access control `biometryCurrentSet` (Face ID / Touch ID only;
 *   the item becomes unreadable when biometrics change).
 * - Android: Keystore key with user authentication required; permanently invalidated when
 *   biometrics change.
 * (expo-secure-store 58.0.3: SecureStore.d.ts, ios/SecureStoreModule.swift,
 * android/.../SecureStoreModule.kt.) An invalidated item reads as null; a cancelled or
 * failed prompt rejects. The password always still works.
 */
export const KEY_ITEM = 'nacre.vaultKey.v1';
/** Non-secret marker, so the app knows to offer biometrics without prompting first. */
export const FLAG_ITEM = 'nacre.biometric.v1';

export type BiometricRead =
  | { kind: 'key'; key: Uint8Array }
  /** Biometrics changed or the key is gone: biometric unlock was turned off. */
  | { kind: 'gone' }
  /** The prompt was cancelled or failed; try again or use the password. */
  | { kind: 'cancelled' };

export interface BiometricOptions {
  secure: SecureItems;
  /** SecureStore.canUseBiometricAuthentication: hardware present and biometrics enrolled. */
  canUse: () => boolean;
  /** Options for the protected item (requireAuthentication, keychainAccessible). */
  keyOptions: object;
  /** Options for the marker item. */
  flagOptions: object;
}

export function createBiometricUnlock(opts: BiometricOptions) {
  const { secure, keyOptions, flagOptions } = opts;

  const unlock = {
    available(): boolean {
      try {
        return opts.canUse();
      } catch {
        return false;
      }
    },

    async isEnabled(): Promise<boolean> {
      return (await secure.getItemAsync(FLAG_ITEM, flagOptions)) === '1';
    },

    /** Stores the vault key behind biometrics. Android prompts here; iOS does not. */
    async enable(key: Uint8Array): Promise<void> {
      if (key.length !== VAULT_KEY_BYTES) throw new Error('Invalid vault key.');
      await secure.deleteItemAsync(KEY_ITEM, keyOptions); // drop any invalidated item first
      await secure.setItemAsync(KEY_ITEM, base64.encode(key), keyOptions);
      await secure.setItemAsync(FLAG_ITEM, '1', flagOptions);
    },

    async disable(): Promise<void> {
      await secure.deleteItemAsync(KEY_ITEM, keyOptions);
      await secure.deleteItemAsync(FLAG_ITEM, flagOptions);
    },

    /** Shows the system prompt and returns the vault key. The caller wipes it. */
    async read(prompt: string): Promise<BiometricRead> {
      let raw: string | null;
      try {
        raw = await secure.getItemAsync(KEY_ITEM, { ...keyOptions, authenticationPrompt: prompt });
      } catch {
        return { kind: 'cancelled' };
      }
      let key: Uint8Array | null = null;
      if (raw !== null) {
        try {
          key = base64.decode(raw);
        } catch {
          key = null;
        }
      }
      if (!key || key.length !== VAULT_KEY_BYTES) {
        key?.fill(0);
        await unlock.disable();
        return { kind: 'gone' };
      }
      return { kind: 'key', key };
    },
  };
  return unlock;
}

export type BiometricUnlock = ReturnType<typeof createBiometricUnlock>;
