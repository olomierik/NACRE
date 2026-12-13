import 'server-only';
import { viemBondedChain, type BondedChain } from '@aetherpay/db';

let cached: BondedChain | null | undefined;

/**
 * The guarantee contracts from BONDED_* (the same variables as the API), read only: the
 * dashboard never holds a key, every transaction is sent from the user's wallet. Null when
 * the contracts are not configured.
 */
export function bondedChain(): BondedChain | null {
  if (cached !== undefined) return cached;
  const e = process.env;
  const addrs = [
    e.BONDED_REGISTRY,
    e.BONDED_BOND_VAULT,
    e.BONDED_MONITOR_STAKING,
    e.BONDED_SETTLEMENT,
    e.BONDED_DISPUTE_COURT,
  ];
  const [registry, bondVault, monitorStaking, settlement, disputeCourt] = addrs;
  if (!registry || !bondVault || !monitorStaking || !settlement || !disputeCourt) {
    cached = null;
    return cached;
  }
  try {
    cached = viemBondedChain({
      chainId: Number(e.BONDED_CHAIN_ID ?? 84532),
      registry,
      bondVault,
      monitorStaking,
      settlement,
      disputeCourt,
      rpcUrls: (e.BONDED_RPC_URLS ?? '')
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean),
    });
  } catch {
    cached = null;
  }
  return cached;
}
