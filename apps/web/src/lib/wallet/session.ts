import { createWalletSession } from '@nacre/wallet-app';
import { walletStorage } from './storage';

/**
 * The web wallet's session: the shared @nacre/wallet-app session over IndexedDB storage.
 * The unlocked wallet lives in module memory, never in React state (docs/WALLET.md);
 * React reads only `status` through useSyncExternalStore.
 */
export const walletSession = createWalletSession({ storage: walletStorage });
