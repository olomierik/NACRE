import { CHANGE, planTransaction, RECEIVE, WalletAccount } from '@nacre/wallet-core';
import { PAYOUT_BATCH_KIND, type PayoutBatchPayload } from '@nacre/shared';
import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import { microsToGrains, parseUsdPerPrl } from './convert.js';
import { checkPayoutTx, nextPayoutWeek, payoutWeekStart } from './service.js';
import { createBatchSigner } from './signing.js';

describe('PRL conversion', () => {
  it('parses the admin’s USD price exactly and refuses nonsense', () => {
    expect(parseUsdPerPrl('0.25')).toBe(250_000n);
    expect(parseUsdPerPrl(' 1234.567891 ')).toBe(1_234_567_891n);
    for (const bad of ['0', '-1', '1e3', '0.0000001', 'abc', '1000000.000001']) {
      expect(() => parseUsdPerPrl(bad)).toThrow();
    }
  });

  it('rounds grains down, never paying more than was earned', () => {
    expect(microsToGrains(25_000_000n, 250_000n)).toBe(10_000_000_000n); // $25 at $0.25 = 100 PRL
    expect(microsToGrains(10_000_000n, 300_000n)).toBe(3_333_333_333n); // 33.333333333… PRL
    expect(microsToGrains(0n, 1n)).toBe(0n);
    expect(() => microsToGrains(-1n, 1n)).toThrow();
    expect(() => microsToGrains(1n, 0n)).toThrow();
  });
});

describe('payout weeks (UTC, from Monday)', () => {
  it('finds the start of this week and the next', () => {
    expect(payoutWeekStart(new Date('2026-12-07T00:00:00Z')).toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
    expect(payoutWeekStart(new Date('2026-12-13T23:59:59Z')).toISOString()).toBe(
      '2026-12-07T00:00:00.000Z',
    );
    expect(payoutWeekStart(new Date('2026-12-03T12:00:00Z')).toISOString()).toBe(
      '2026-11-30T00:00:00.000Z',
    );
    expect(nextPayoutWeek(new Date('2026-12-31T12:00:00Z')).toISOString()).toBe(
      '2027-01-04T00:00:00.000Z',
    );
  });
});

describe('batch signatures', () => {
  it('produce Ed25519 signatures the signer can verify with the public key alone', () => {
    const seed = Buffer.alloc(32, 7).toString('base64');
    const signer = createBatchSigner(seed);
    const sig = signer.sign('{"batch":1}');
    const pub = new Uint8Array(Buffer.from(signer.publicKeyBase64, 'base64'));
    const msg = new TextEncoder().encode('{"batch":1}');
    expect(ed25519.verify(new Uint8Array(Buffer.from(sig, 'base64')), msg, pub)).toBe(true);
    expect(() => createBatchSigner(Buffer.alloc(16).toString('base64'))).toThrow();
  });
});

describe('checkPayoutTx', () => {
  const mnemonic =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const hot = WalletAccount.fromMnemonic(mnemonic, 'regtest', 0);
  const miners = WalletAccount.fromMnemonic(mnemonic, 'regtest', 1);
  const change = hot.address(CHANGE, 0);
  const coin = {
    txid: 'aa'.repeat(32),
    vout: 0,
    valueGrains: 10_000_000_000n,
    scriptHex: hot.address(RECEIVE, 0).scriptHex,
    chain: RECEIVE,
    index: 0,
  } as const;
  const payouts = [
    {
      id: '01938a00-0000-7000-8000-000000000001',
      address: miners.address(RECEIVE, 0).address,
      grains: '100000000',
    },
    {
      id: '01938a00-0000-7000-8000-000000000002',
      address: miners.address(RECEIVE, 1).address,
      grains: '200000000',
    },
  ];
  const payload: PayoutBatchPayload = {
    v: 1,
    kind: PAYOUT_BATCH_KIND,
    batchId: '01938a00-0000-7000-8000-0000000000b1',
    network: 'regtest',
    approvedAt: '2026-12-07T00:00:00.000Z',
    expiresAt: '2026-12-10T00:00:00.000Z',
    usdMicrosPerPrl: '250000',
    payouts,
    totalGrains: '300000000',
  };
  const sign = (recipients: { address: string; grains: bigint }[]) =>
    hot.signTransaction(
      planTransaction({
        network: 'regtest',
        utxos: [coin],
        recipients,
        feeRate: 2n,
        change: { address: change.address, chain: CHANGE, index: 0 },
      }),
    );
  const exact = payouts.map((p) => ({ address: p.address, grains: BigInt(p.grains) }));
  const hotSet = [hot.address(RECEIVE, 0).address, change.address];

  it('accepts exactly the payouts plus change to the hot wallet', () => {
    const tx = sign(exact);
    expect(checkPayoutTx(tx.hex, tx.txid, payload, 'regtest', hotSet)).toBeNull();
    expect(checkPayoutTx(tx.hex, tx.txid, payload, 'regtest', [])).toBeNull();
  });

  it('rejects garbage, a wrong txid, missing payouts and money sent elsewhere', () => {
    const tx = sign(exact);
    expect(checkPayoutTx('00', tx.txid, payload, 'regtest', hotSet)).toMatch(/valid/);
    expect(checkPayoutTx(tx.hex, 'bb'.repeat(32), payload, 'regtest', hotSet)).toMatch(/id/);
    const short = sign([exact[0] ?? { address: '', grains: 0n }]);
    expect(checkPayoutTx(short.hex, short.txid, payload, 'regtest', hotSet)).toMatch(/missing/);
    const extra = sign([
      ...exact,
      { address: miners.address(RECEIVE, 9).address, grains: 50_000n },
    ]);
    expect(checkPayoutTx(extra.hex, extra.txid, payload, 'regtest', hotSet)).toMatch(
      /not a payout/,
    );
    // Without a configured hot wallet, at most one output may be change.
    expect(checkPayoutTx(extra.hex, extra.txid, payload, 'regtest', [])).toMatch(/more than one/);
  });
});
