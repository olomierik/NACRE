import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { grainsToPrl, prlToGrains } from '../src/chain/amount.js';
import { createIndexer, type ChainIndexer } from '../src/chain/indexer.js';
import { createPearlRpc, type PearlRpc } from '../src/chain/rpc.js';
import type { Db } from '../src/lib/db.js';
import { buildTestApp, resetDb } from './helpers.js';

/**
 * M7 acceptance against a REAL pearld on regtest (opt-in; CI skips it). Needs a node with
 * --txindex mining to MINING_ADDRESS past coinbase maturity, and the official oyster wallet
 * holding that address (it signs; Nacre's own signer is M8). See docs/SETUP.md "Pearl regtest".
 *
 *   PEARL_LIVE_RPC_URL=http://127.0.0.1:18334 PEARL_LIVE_RPC_USER=… PEARL_LIVE_RPC_PASS=…
 *   OYSTER_RPC_URL=http://127.0.0.1:18332 OYSTER_RPC_USER=… OYSTER_RPC_PASS=…
 *   OYSTER_PASSPHRASE=… MINING_ADDRESS=rprl1p… pnpm --filter @nacre/api exec vitest run test/regtest.live.test.ts
 */
const env = process.env;
const live = Boolean(env.PEARL_LIVE_RPC_URL && env.OYSTER_RPC_URL && env.MINING_ADDRESS);

describe.skipIf(!live)('regtest: real pearld + official wallet', () => {
  let node: PearlRpc;
  let wallet: PearlRpc;
  let app: FastifyInstance;
  let db: Db;
  let indexer: ChainIndexer;
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });

  beforeAll(async () => {
    node = createPearlRpc({
      url: env.PEARL_LIVE_RPC_URL ?? '',
      user: env.PEARL_LIVE_RPC_USER ?? '',
      pass: env.PEARL_LIVE_RPC_PASS ?? '',
      timeoutMs: 60_000,
    });
    wallet = createPearlRpc({
      url: env.OYSTER_RPC_URL ?? '',
      user: env.OYSTER_RPC_USER ?? '',
      pass: env.OYSTER_RPC_PASS ?? '',
    });
    ({ app, db } = await buildTestApp({
      chainRpc: node,
      envOverrides: { PEARL_NETWORK: 'regtest' },
    }));
    await resetDb(db);
    indexer = createIndexer({ db, rpc: node, log: pino({ level: 'silent' }) });
  }, 60_000);
  afterAll(async () => {
    wallet.close();
    await app.close();
  });

  it('indexes the real chain exactly', async () => {
    const r = await indexer.syncOnce();
    const height = await node.call<number>('getblockcount');
    expect(r.tip).toBeGreaterThanOrEqual(height);
    expect(await db.chainBlock.count()).toBe(r.tip + 1);
    for (const h of [0, 1, Math.floor(r.tip / 2), r.tip]) {
      const ours = await db.chainBlock.findUniqueOrThrow({ where: { height: h } });
      expect(ours.hash).toBe(await node.call<string>('getblockhash', [h]));
    }
    const tip = (await app.inject({ method: 'GET', url: '/wallet/tip' })).json<{
      height: number;
    }>();
    expect(tip.height).toBe(r.tip);
  }, 600_000);

  it('fetches UTXOs and history, and broadcasts a transaction signed by the official wallet', async () => {
    const utxos = (await post('/wallet/utxos', { addresses: [env.MINING_ADDRESS] })).json<{
      utxos: {
        txid: string;
        vout: number;
        valueGrains: string;
        spendable: boolean;
        coinbase: boolean;
      }[];
    }>().utxos;
    const coin = utxos.find((u) => u.spendable && u.coinbase);
    expect(coin, 'needs a coinbase output past maturity (101+ blocks)').toBeDefined();
    if (!coin) return;

    // The node's own UTXO view agrees with ours.
    const txout = await node.call<{ value: string | number }>('gettxout', [coin.txid, coin.vout]);
    expect(BigInt(coin.valueGrains)).toBe(prlToGrains(txout.value));

    const dest = await wallet.call<string>('getnewaddress');
    const fee = 10_000n; // grains
    const sendGrains = BigInt(coin.valueGrains) - fee;
    const unsigned = await node.call<string>('createrawtransaction', [
      [{ txid: coin.txid, vout: coin.vout }],
      // createrawtransaction takes PRL amounts; exact for this magnitude.
      { [dest]: Number(grainsToPrl(sendGrains)) },
    ]);
    await wallet.call('walletpassphrase', [env.OYSTER_PASSPHRASE ?? '', 60]);
    const signed = await wallet.call<{ hex: string; complete: boolean }>('signrawtransaction', [
      unsigned,
    ]);
    expect(signed.complete).toBe(true);

    const res = await post('/wallet/broadcast', { rawTxHex: signed.hex });
    expect(res.statusCode, res.body).toBe(200);
    const { txid } = res.json<{ txid: string }>();
    expect(await node.call<string[]>('getrawmempool')).toContain(txid);

    // Pending: visible to the wallet API straight away.
    await indexer.syncOnce();
    let mine = (await post('/wallet/utxos', { addresses: [dest] })).json<{
      utxos: { txid: string; valueGrains: string; confirmations: number }[];
    }>().utxos;
    expect(mine).toEqual([
      expect.objectContaining({ txid, valueGrains: sendGrains.toString(), confirmations: 0 }),
    ]);
    // The spent coin is no longer offered.
    const after = (await post('/wallet/utxos', { addresses: [env.MINING_ADDRESS] })).json<{
      utxos: { txid: string; vout: number }[];
    }>().utxos;
    expect(after.some((u) => u.txid === coin.txid && u.vout === coin.vout)).toBe(false);
    const history = (await post('/wallet/history', { addresses: [dest] })).json<{
      transactions: { txid: string; netGrains: string }[];
    }>().transactions;
    expect(history[0]).toMatchObject({ txid, netGrains: sendGrains.toString() });

    // Confirmed once the (continuously mining) node includes it in a block.
    const deadline = Date.now() + 240_000;
    for (;;) {
      await indexer.syncOnce();
      mine = (await post('/wallet/utxos', { addresses: [dest] })).json<{ utxos: typeof mine }>()
        .utxos;
      if ((mine[0]?.confirmations ?? 0) >= 1 || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 5_000));
    }
    expect(mine[0]?.confirmations).toBeGreaterThanOrEqual(1);
  }, 600_000);
});
