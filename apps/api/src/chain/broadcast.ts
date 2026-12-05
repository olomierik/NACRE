import { PearlRpcError, RpcCode, type PearlRpc } from './rpc.js';

export type BroadcastResult =
  | { ok: true; txid: string }
  | { ok: false; code: 'tx_rejected' | 'invalid_transaction'; reason: string };

/**
 * Relays a signed transaction to pearld. Idempotent: a transaction the node already has
 * (mempool, or a block with --txindex) counts as broadcast, so a retry after a timeout is
 * never reported as a failure. Throws `PearlRpcError` (transport) when the node can't be
 * reached; the caller decides how to report that.
 */
export async function broadcastTx(rpc: PearlRpc, hex: string): Promise<BroadcastResult> {
  let txid: string | undefined;
  const known = async (id: string): Promise<boolean> => {
    try {
      await rpc.call('getrawtransaction', [id, 0]);
      return true;
    } catch (e) {
      // Not knowing is not the same as not finding out: a node we can't reach must not
      // turn into "rejected", or the caller could undo a payment that went through.
      if (e instanceof PearlRpcError && e.isTransport) throw e;
      return false;
    }
  };
  try {
    // Dry run first so policy failures come back with the node's reason. maxfeerate is a
    // required param; 0 applies the node's default cap of 0.1 PRL/kvB, which rejects
    // absurd fees (pearl@88b0d21 node/btcjson/chainsvrcmds.go, node/rpcserver.go).
    const [check] = await rpc.call<{ txid?: string; allowed: boolean; 'reject-reason'?: string }[]>(
      'testmempoolaccept',
      [[hex], 0],
    );
    txid = check?.txid;
    if (check && !check.allowed) {
      if (txid !== undefined && (await known(txid))) return { ok: true, txid };
      return { ok: false, code: 'tx_rejected', reason: check['reject-reason'] ?? 'unknown reason' };
    }
    const sent = await rpc.call<string>('sendrawtransaction', [hex]);
    return { ok: true, txid: sent };
  } catch (e) {
    if (e instanceof PearlRpcError && !e.isTransport) {
      if (e.code === RpcCode.VerifyAlreadyInChain && txid !== undefined) return { ok: true, txid };
      if (e.code === RpcCode.Deserialization) {
        return { ok: false, code: 'invalid_transaction', reason: 'Not a valid Pearl transaction.' };
      }
      if (txid !== undefined && (await known(txid))) return { ok: true, txid };
      return { ok: false, code: 'tx_rejected', reason: e.message };
    }
    throw e;
  }
}
