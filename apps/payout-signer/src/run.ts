import { WalletError, type PearlNetwork, type WalletAccount } from '@nacre/wallet-core';
import type { ApiClient } from './client.js';
import { SignerRefusal } from './errors.js';
import type { Journal } from './journal.js';
import { checkCaps, type Caps } from './limits.js';
import { buildPayoutTx, hotWalletAddresses } from './sign.js';
import { verifyBatch } from './verify.js';

export interface SignerDeps {
  api: ApiClient;
  account: WalletAccount;
  network: PearlNetwork;
  /** The API's batch-signing public key (Ed25519, 32 bytes). */
  publicKey: Uint8Array;
  caps: Caps;
  /** Highest fee rate the signer will pay, in grains/vB; the API's estimate is capped to it. */
  maxFeeRate: bigint;
  journal: Journal;
  now?: () => Date;
  log?: (msg: string, fields?: Record<string, string>) => void;
}

export type RunResult = 'idle' | 'signed' | 'resent' | 'refused';

/**
 * One poll: fetch the next batch, verify it, check the caps, sign, record in the journal,
 * report. A batch already in the journal is reported again with the same transaction, so
 * it can never be paid twice by two different transactions.
 */
export async function runOnce(deps: SignerDeps): Promise<RunResult> {
  const { api, journal } = deps;
  const log = deps.log ?? (() => undefined);
  const now = (deps.now ?? (() => new Date()))();
  const next = await api.nextBatch();
  if (!next) return 'idle';

  const prior = journal.get(next.batchId);
  if (prior) {
    await api.report(next.batchId, {
      outcome: 'signed',
      txid: prior.txid,
      rawTxHex: prior.rawTxHex,
      feeGrains: prior.feeGrains,
    });
    log('re-sent signed batch', { batch: next.batchId, txid: prior.txid });
    return 'resent';
  }

  let signed;
  let totalGrains: string;
  try {
    const batch = verifyBatch(next.payload, next.signature, {
      publicKey: deps.publicKey,
      network: deps.network,
      now,
    });
    if (batch.batchId !== next.batchId) {
      throw new SignerRefusal('bad_payload', 'The batch id does not match its payload.');
    }
    checkCaps(batch, deps.caps, journal, now);
    const { receive, change } = hotWalletAddresses(deps.account);
    const [utxos, estimate] = await Promise.all([
      api.utxos([receive.address, change.address]),
      api.feeRate(),
    ]);
    const feeRate = estimate < deps.maxFeeRate ? estimate : deps.maxFeeRate;
    try {
      signed = buildPayoutTx(deps.account, batch, utxos, feeRate);
    } catch (e) {
      if (e instanceof WalletError) throw new SignerRefusal(e.code, e.message);
      throw e;
    }
    totalGrains = batch.totalGrains;
  } catch (e) {
    if (!(e instanceof SignerRefusal)) throw e;
    await api.report(next.batchId, { outcome: 'refused', code: e.code, message: e.message });
    log('refused batch', { batch: next.batchId, code: e.code });
    return 'refused';
  }

  journal.add({
    batchId: next.batchId,
    txid: signed.txid,
    rawTxHex: signed.hex,
    feeGrains: signed.feeGrains.toString(),
    totalGrains,
    signedAt: now.toISOString(),
  });
  await api.report(next.batchId, {
    outcome: 'signed',
    txid: signed.txid,
    rawTxHex: signed.hex,
    feeGrains: signed.feeGrains.toString(),
  });
  log('signed batch', { batch: next.batchId, txid: signed.txid, totalGrains });
  return 'signed';
}
