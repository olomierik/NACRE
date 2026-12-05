import { CHANGE, RECEIVE, WalletAccount, planTransaction } from '@nacre/wallet-core';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prlToGrains } from '../src/chain/amount.js';
import { createIndexer, type ChainIndexer } from '../src/chain/indexer.js';
import { createPearlRpc, type PearlRpc } from '../src/chain/rpc.js';
import type { Db } from '../src/lib/db.js';
import { buildTestApp, resetDb } from './helpers.js';

/**
 * M7 + M8 acceptance against a REAL pearld on regtest (opt-in; CI skips it). Needs a node with
 * --txindex mining past coinbase maturity (101+ blocks) to the first BIP-86 address of the
 * public BIP-39 test mnemonic below, and the official oyster wallet created from that same
 * mnemonic. See docs/SETUP.md "Pearl regtest".
 *
 * Oyster cannot sign without broadcasting (wallet/wallet/wallet.go SignTransaction is
 * "not currently implemented" at pearl@88b0d21), so the payment is planned and signed by
 * Nacre's own @nacre/wallet-core; the node accepting it, and oyster seeing it arrive, is
 * the check.
 *
 *   PEARL_LIVE_RPC_URL=http://127.0.0.1:18334 PEARL_LIVE_RPC_USER=… PEARL_LIVE_RPC_PASS=…
 *   OYSTER_RPC_URL=http://127.0.0.1:18332 OYSTER_RPC_USER=… OYSTER_RPC_PASS=…
 *   pnpm --filter @nacre/api exec vitest run test/regtest.live.test.ts
 */
const env = process.env;
const live = Boolean(env.PEARL_LIVE_RPC_URL && env.OYSTER_RPC_URL);

// Public test vector (BIP-39). Test funds on a private regtest chain only.
const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const account = WalletAccount.fromMnemonic(TEST_MNEMONIC, 'regtest');
const MINING_ADDRESS = account.address(RECEIVE, 0).address;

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

  it('builds a payment with wallet-core from /wallet data, broadcasts it, and the official wallet receives it', async () => {
    // Oyster's first address from the same mnemonic is the one wallet-core derives (BIP-86).
    expect(MINING_ADDRESS).toBe('rprl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqpdsa55');
    await indexer.syncOnce();
    const utxos = (await post('/wallet/utxos', { addresses: [MINING_ADDRESS] })).json<{
      utxos: {
        txid: string;
        vout: number;
        valueGrains: string;
        scriptHex: string;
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

    // Pay a fresh address of the official wallet: wallet-core picks coins, prices the fee
    // from /wallet/fee-estimate and returns change to this wallet.
    const fees = (await app.inject({ method: 'GET', url: '/wallet/fee-estimate' })).json<{
      normal: string;
    }>();
    const dest = await wallet.call<string>('getnewaddress');
    const sendGrains = 1_000n * 100_000_000n; // 1,000 PRL
    const plan = planTransaction({
      network: 'regtest',
      utxos: utxos.map((u) => ({
        txid: u.txid,
        vout: u.vout,
        valueGrains: BigInt(u.valueGrains),
        scriptHex: u.scriptHex,
        spendable: u.spendable,
        chain: RECEIVE,
        index: 0,
      })),
      recipients: [{ address: dest, grains: sendGrains }],
      feeRate: BigInt(fees.normal),
      change: { ...account.address(CHANGE, 0), chain: CHANGE },
    });
    const tx = account.signTransaction(plan);

    const res = await post('/wallet/broadcast', { rawTxHex: tx.hex });
    expect(res.statusCode, res.body).toBe(200);
    const { txid } = res.json<{ txid: string }>();
    expect(txid).toBe(tx.txid);
    expect(await node.call<string[]>('getrawmempool')).toContain(txid);
    // A retried broadcast is idempotent.
    const again = await post('/wallet/broadcast', { rawTxHex: tx.hex });
    expect(again.json()).toEqual({ txid });

    // Pending: visible to the wallet API straight away.
    await indexer.syncOnce();
    let mine = (await post('/wallet/utxos', { addresses: [dest] })).json<{
      utxos: { txid: string; valueGrains: string; confirmations: number }[];
    }>().utxos;
    expect(mine).toEqual([
      expect.objectContaining({ txid, valueGrains: sendGrains.toString(), confirmations: 0 }),
    ]);
    // The spent coins are no longer offered; the change is.
    const changeAddr = account.address(CHANGE, 0).address;
    const after = (await post('/wallet/utxos', { addresses: [MINING_ADDRESS, changeAddr] })).json<{
      utxos: { txid: string; vout: number; address: string; valueGrains: string }[];
    }>().utxos;
    for (const input of plan.inputs) {
      expect(after.some((u) => u.txid === input.txid && u.vout === input.vout)).toBe(false);
    }
    expect(after).toContainEqual(
      expect.objectContaining({
        txid,
        address: changeAddr,
        valueGrains: plan.changeGrains.toString(),
      }),
    );
    const history = (await post('/wallet/history', { addresses: [dest] })).json<{
      transactions: { txid: string; netGrains: string }[];
    }>().transactions;
    expect(history[0]).toMatchObject({ txid, netGrains: sendGrains.toString() });

    // Confirmed once the (continuously mining) node includes it in a block.
    const deadline = Date.now() + 300_000;
    for (;;) {
      await indexer.syncOnce();
      mine = (await post('/wallet/utxos', { addresses: [dest] })).json<{ utxos: typeof mine }>()
        .utxos;
      if ((mine[0]?.confirmations ?? 0) >= 1 || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 5_000));
    }
    expect(mine[0]?.confirmations).toBeGreaterThanOrEqual(1);

    // The official wallet sees the payment, to the grain.
    const received = await wallet.call<string | number>('getreceivedbyaddress', [dest, 1]);
    expect(prlToGrains(received)).toBe(sendGrains);
  }, 600_000);
});
