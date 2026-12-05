import { createWalletFetch, createWalletSession } from '@nacre/wallet-app';
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { config } from './config';
import { createBiometricUnlock } from './lib/biometric';
import { createDeviceStorage } from './lib/device-storage';

/**
 * The app's single wallet session, storage and API client. The unlocked wallet lives only in
 * this module's memory (docs/WALLET.md); screens read `status` and call these functions.
 */
export const walletStorage = createDeviceStorage({
  secure: SecureStore,
  metaFile: new File(Paths.document, 'wallet-settings.json'),
  // Readable only while the device is unlocked; never restored onto another device.
  vaultOptions: { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
});

export const walletSession = createWalletSession({ storage: walletStorage });

export const biometrics = createBiometricUnlock({
  secure: SecureStore,
  canUse: () => SecureStore.canUseBiometricAuthentication(),
  keyOptions: {
    requireAuthentication: true,
    // Shown by Android when the key is first stored (iOS asks only when it is read).
    authenticationPrompt: 'Confirm to unlock your Erica CFO Labs wallet with biometrics',
    // Needs a device passcode; dropped by the OS if the passcode is removed.
    keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
  },
  flagOptions: { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY },
});

/** Public /wallet API: no login, no cookies, no Authorization header. */
export const walletFetch = createWalletFetch({ baseUrl: config.apiUrl });

/** Removes the wallet, its settings and the biometric key from this phone. */
export async function removeWallet(): Promise<void> {
  await biometrics.disable();
  await walletSession.remove();
}
