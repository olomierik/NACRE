import {
  CHANGE,
  planTransaction,
  RECEIVE,
  type DerivedAddress,
  type SignedTransaction,
  type Utxo,
  type WalletAccount,
} from '@nacre/wallet-core';
import type { PayoutBatchPayload } from '@nacre/shared';
import type { ApiUtxo } from './client.js';

/**
 * The hot wallet uses two addresses of its BIP-86 account: receive/0 (fund it here) and
 * change/0 (every payout's change). Few addresses keep its coins easy to find; it is
 * Nacre's own operating wallet, so address reuse costs no user privacy.
 */
export function hotWalletAddresses(account: WalletAccount): {
  receive: DerivedAddress;
  change: DerivedAddress;
} {
  return { receive: account.address(RECEIVE, 0), change: account.address(CHANGE, 0) };
}

/** Builds and signs the one transaction that pays every payout in the batch. */
export function buildPayoutTx(
  account: WalletAccount,
  batch: PayoutBatchPayload,
  apiUtxos: ApiUtxo[],
  feeRate: bigint,
): SignedTransaction {
  const { receive, change } = hotWalletAddresses(account);
  const where = new Map([
    [receive.address, receive],
    [change.address, change],
  ]);
  const utxos: Utxo[] = [];
  for (const u of apiUtxos) {
    const at = where.get(u.address);
    if (!at) continue;
    utxos.push({
      txid: u.txid,
      vout: u.vout,
      valueGrains: BigInt(u.valueGrains),
      scriptHex: u.scriptHex,
      chain: at.chain,
      index: at.index,
      spendable: u.spendable,
    });
  }
  const plan = planTransaction({
    network: account.network,
    utxos,
    recipients: batch.payouts.map((p) => ({ address: p.address, grains: BigInt(p.grains) })),
    feeRate,
    change: { address: change.address, chain: change.chain, index: change.index },
  });
  return account.signTransaction(plan);
}
