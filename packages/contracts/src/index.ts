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
}

/** The contract refuses a slippage limit above this. */
export const AETHER_VAULT_SLIPPAGE_CAP_BPS = 1_000;
/** Most tokens one vault can list. */
export const AETHER_VAULT_MAX_MARKETS = 32;
