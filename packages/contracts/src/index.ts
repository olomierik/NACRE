/**
 * Bonded API Guarantees contracts on Base (UNAUDITED until the external audit):
 *
 * - GuaranteeRegistry: each provider's promise, terms locked per epoch, signing key, maintenance.
 * - BondVault: USDC bonds, 14-day withdrawal delay, frozen while claims are open.
 * - MonitorStaking: monitor stakes and the active monitor set.
 * - Settlement: epoch roots signed by two thirds of monitors, challenge window, Merkle claims.
 * - DisputeCourt: provider disputes, decided by an arbitrator multisig within 72 hours.
 *
 * Every contract is a UUPS proxy owned by a multisig, with a guardian pause switch.
 */
export {
  bondedProxyAbi,
  bondedProxyBytecode,
  bondVaultAbi,
  bondVaultBytecode,
  disputeCourtAbi,
  disputeCourtBytecode,
  guaranteeRegistryAbi,
  guaranteeRegistryBytecode,
  monitorStakingAbi,
  monitorStakingBytecode,
  settlementAbi,
  settlementBytecode,
} from './generated/contracts.js';

/** Settlement.State, by index. */
export const EPOCH_STATES = ['none', 'challenge', 'disputed', 'finalized', 'voided'] as const;

/** DisputeCourt.Outcome, by index. */
export const DISPUTE_OUTCOMES = ['pending', 'upheld', 'rejected', 'expired'] as const;

export const WITHDRAW_DELAY_SECONDS = 14 * 86_400;
export const CHALLENGE_WINDOW_SECONDS = 24 * 3_600;
export const CLAIM_PERIOD_SECONDS = 90 * 86_400;
export const DECISION_WINDOW_SECONDS = 72 * 3_600;

/** Contract addresses of one deployment. */
export interface BondedDeployment {
  chainId: number;
  usdc: `0x${string}`;
  registry: `0x${string}`;
  bondVault: `0x${string}`;
  monitorStaking: `0x${string}`;
  settlement: `0x${string}`;
  disputeCourt: `0x${string}`;
}
