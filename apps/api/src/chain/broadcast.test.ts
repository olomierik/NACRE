import { describe, expect, it } from 'vitest';
import { broadcastTx } from './broadcast.js';
import { PearlRpcError, RpcCode, type PearlRpc } from './rpc.js';

const TXID = 'ab'.repeat(32);
type Handler = (method: string) => unknown;
const rpcOf = (handler: Handler) =>
  ({
    call: (method: string) => {
      try {
        return Promise.resolve(handler(method));
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    },
    close: () => undefined,
  }) as unknown as PearlRpc;
const notAllowed = [{ txid: TXID, allowed: false, 'reject-reason': 'already have transaction' }];

describe('broadcastTx', () => {
  it('counts a transaction the node already has as broadcast', async () => {
    const rpc = rpcOf((m) => (m === 'testmempoolaccept' ? notAllowed : '00'));
    expect(await broadcastTx(rpc, '00')).toEqual({ ok: true, txid: TXID });
  });

  it('reports a rejection when the node does not know the transaction', async () => {
    const rpc = rpcOf((m) => {
      if (m === 'testmempoolaccept') return notAllowed;
      throw new PearlRpcError('No information available about transaction', -5, m);
    });
    expect(await broadcastTx(rpc, '00')).toMatchObject({ ok: false, code: 'tx_rejected' });
  });

  it('throws, never "rejected", when it cannot find out whether the node has it', async () => {
    const rpc = rpcOf((m) => {
      if (m === 'testmempoolaccept') return notAllowed;
      throw new PearlRpcError('timeout', null, m);
    });
    await expect(broadcastTx(rpc, '00')).rejects.toMatchObject({ isTransport: true });

    const afterSend = rpcOf((m) => {
      if (m === 'testmempoolaccept') return [{ txid: TXID, allowed: true }];
      if (m === 'sendrawtransaction') throw new PearlRpcError('rejected', RpcCode.Verify, m);
      throw new PearlRpcError('timeout', null, m);
    });
    await expect(broadcastTx(afterSend, '00')).rejects.toMatchObject({ isTransport: true });
  });
});
