/**
 * AetherVault (UNAUDITED): an on-chain trading vault the owner deploys from their own wallet.
 * The agent key may only swap the vault's stablecoin for owner-listed tokens (and back) on one
 * Uniswap v3 router, paid back to the vault, near the Chainlink price and within caps. See
 * contracts/AetherVault.sol.
 */
export { aetherVaultAbi, aetherVaultBytecode } from './generated/aether-vault.js';

/** Constructor `Limits` tuple. Amounts are in the quote token's units (6 dp for USDC/USDG). */
export interface AetherVaultLimits {
  maxBuy: bigint;
  maxExposure: bigint;
  maxDailyVolume: bigint;
  maxSlippageBps: number;
  agentMaySell: boolean;
  /** Agent buys stop once the vault is this far below its value at the day's start (0 = off). */
  maxDailyLossBps: number;
}

/** The contract refuses a slippage limit above this. */
export const AETHER_VAULT_SLIPPAGE_CAP_BPS = 1_000;
/** Highest swap fee a vault can be deployed with (0.30%). */
export const AETHER_VAULT_FEE_CAP_BPS = 30;
/** Longest seal, in seconds. */
export const AETHER_VAULT_MAX_SEAL_SEC = 365 * 24 * 3600;
/** Most tokens one vault can list. */
export const AETHER_VAULT_MAX_MARKETS = 32;
