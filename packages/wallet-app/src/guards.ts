import {
  checkAddress,
  networkParams,
  type AddressCheck,
  type PearlNetwork,
} from '@nacre/wallet-core';

/**
 * The seven mistake-proofing rules from docs/WALLET.md. Most money lost in wallets is lost to
 * user mistakes, not hackers: wrong network, fake tokens, address poisoning, clipboard
 * hijacking, fat-fingered amounts and fees.
 */

// Rule 1: validate checksum and HRP; name common wrong formats (0x…, bc1…, T…, Solana).
export function validateRecipient(input: string, network: PearlNetwork): AddressCheck {
  return checkAddress(input, network);
}

// Rule 2: WPRL (Ethereum) and other "PRL"-named tokens are not native Pearl.
export const NOT_NATIVE_PEARL_WARNING =
  'Only send native Pearl (PRL) on the Pearl network. WPRL on Ethereum, and other tokens ' +
  'called “PRL” or “Pearl” (such as Perle on Solana or Oyster Pearl), are different assets: ' +
  'sending them here, or sending PRL to their addresses, loses the funds.';

/** Extra warning when the pasted address belongs to a chain where look-alike tokens live. */
export function foreignTokenWarning(check: AddressCheck): string | null {
  if (check.ok) return null;
  return ['ethereum', 'solana', 'tron', 'bitcoin'].includes(check.problem)
    ? NOT_NATIVE_PEARL_WARNING
    : null;
}

// Rule 3: address poisoning. Attackers send dust from an address that shares the first and
// last characters with one you use, hoping you copy it from history.
/** The part users actually compare: after the HRP, the separator and the version char. */
function body(address: string, network: PearlNetwork): string {
  return address.toLowerCase().slice(networkParams(network).hrp.length + 2);
}

export function poisoningMatch(
  candidate: string,
  known: readonly string[],
  network: PearlNetwork,
): string | null {
  const c = body(candidate, network);
  if (c.length < 8) return null;
  for (const k of known) {
    const b = body(k, network);
    if (b === c) return null; // exactly a known address: fine
  }
  return (
    known.find((k) => {
      const b = body(k, network);
      return b.slice(0, 4) === c.slice(0, 4) && b.slice(-4) === c.slice(-4);
    }) ?? null
  );
}

// Rule 4: after a paste, show the whole address with the middle emphasised, so a swapped
// address (clipboard hijacking) can be spotted by comparing it with the source.
export function splitForComparison(address: string, edge = 8): [string, string, string] {
  if (address.length <= edge * 2) return [address, '', ''];
  return [address.slice(0, edge), address.slice(edge, -edge), address.slice(-edge)];
}

// Rule 5: large send (> 25% of balance, or above the user's own limit) needs an extra yes.
export function isLargeSend(amount: bigint, balance: bigint, userLimit: bigint | null): boolean {
  if (userLimit !== null && amount > userLimit) return true;
  return balance > 0n && amount * 4n > balance;
}

// Rule 6: a fee above 10% of the amount needs an explicit confirmation.
export function isFeeHigh(fee: bigint, amount: bigint): boolean {
  return fee * 10n > amount;
}

// Rule 7: test networks look different (orange banner) and refuse mainnet addresses
// (enforced by checkAddress: wrong_network).
export function networkBanner(network: PearlNetwork): { tone: 'orange'; text: string } | null {
  return networkParams(network).isTestnet
    ? {
        tone: 'orange',
        text: `Test network (${network}). Coins here have no value, and mainnet addresses are refused.`,
      }
    : null;
}
