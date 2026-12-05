import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeTransaction, estimateVsize } from '@nacre/wallet-core';
import type { SignerReport } from '@nacre/shared';
import { describe, expect, it } from 'vitest';
import {
  buildPayoutTx,
  hotWalletAddresses,
  openJournal,
  parseSignerEnv,
  runOnce,
  type ApiClient,
  type ApiUtxo,
  type NextBatch,
  type SignerDeps,
} from '../src/index.js';
import {
  BATCH_ID,
  hot,
  minerAddress,
  MNEMONIC,
  NOW,
  payload,
  publicKey,
  signed,
} from './helpers.js';

const { receive, change } = hotWalletAddresses(hot);
const coin = (n: number, grains: bigint, address = receive): ApiUtxo => ({
  txid: n.toString(16).padStart(64, '0'),
  vout: 0,
  address: address.address,
  valueGrains: grains.toString(),
  scriptHex: address.scriptHex,
  spendable: true,
});

function fakeApi(batches: (NextBatch | null)[], utxos: ApiUtxo[] = [coin(1, 500_000_000n)]) {
  const reports: { batchId: string; report: SignerReport }[] = [];
  const api: ApiClient = {
    nextBatch: () => Promise.resolve(batches.shift() ?? null),
    report: (batchId, report) => {
      reports.push({ batchId, report });
      return Promise.resolve({ status: 'broadcast', txid: null });
    },
    utxos: () => Promise.resolve(utxos),
    feeRate: () => Promise.resolve(500n),
  };
  return { api, reports };
}

const deps = (api: ApiClient, over: Partial<SignerDeps> = {}): SignerDeps => ({
  api,
  account: hot,
  network: 'regtest',
  publicKey,
  caps: { maxPayoutGrains: 10n ** 12n, maxBatchGrains: 10n ** 12n, maxDailyGrains: 10n ** 12n },
  maxFeeRate: 5n,
  journal: openJournal(mkdtempSync(join(tmpdir(), 'signer-'))),
  now: () => NOW,
  ...over,
});

describe('buildPayoutTx', () => {
  it('pays every payout exactly, from the hot wallet’s own coins only, change to change/0', () => {
    const foreign = { ...coin(9, 9_000_000_000n), address: minerAddress(5) };
    const tx = buildPayoutTx(
      hot,
      payload(),
      [foreign, coin(1, 100_000_000n), coin(2, 200_000_000n, change)],
      2n,
    );
    const out = decodeTransaction(tx.hex, 'regtest').outputs;
    expect(out).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ address: minerAddress(0), grains: 150_000_000n }),
        expect.objectContaining({ address: minerAddress(1), grains: 25_000_000n }),
        expect.objectContaining({ address: change.address }),
      ]),
    );
    expect(out).toHaveLength(3);
  });
});

describe('runOnce', () => {
  it('does nothing when no batch waits', async () => {
    const { api, reports } = fakeApi([null]);
    expect(await runOnce(deps(api))).toBe('idle');
    expect(reports).toEqual([]);
  });

  it('signs, journals, and reports; the fee rate is capped; a retry re-sends the same tx', async () => {
    const b = signed();
    const { api, reports } = fakeApi([b, b]);
    const logs: string[] = [];
    const d = deps(api, { log: (m) => logs.push(m) });
    expect(await runOnce(d)).toBe('signed');
    const first = reports[0]?.report;
    expect(first?.outcome).toBe('signed');
    if (first?.outcome !== 'signed') throw new Error('not signed');
    expect(decodeTransaction(first.rawTxHex, 'regtest').txid).toBe(first.txid);
    // Paid at the 5 grains/vB cap, not the API's 500: one coin in, two payouts + change out.
    expect(BigInt(first.feeGrains)).toBe(BigInt(estimateVsize(1, 3)) * 5n);
    expect(d.journal.get(BATCH_ID)?.txid).toBe(first.txid);

    expect(await runOnce(d)).toBe('resent');
    expect(reports[1]?.report).toEqual(first);
    expect(logs).toEqual(['signed batch', 're-sent signed batch']);
  });

  it('refuses (and reports) bad batches, caps, mismatched ids and missing funds', async () => {
    const tampered = { ...signed(), signature: signed({ totalGrains: '1' }).signature };
    const otherId = { ...signed(), batchId: '01938a00-0000-7000-8000-0000000000b2' };
    const { api, reports } = fakeApi([tampered, otherId]);
    expect(await runOnce(deps(api))).toBe('refused');
    expect(await runOnce(deps(api))).toBe('refused');
    expect(reports.map((r) => r.report)).toEqual([
      { outcome: 'refused', code: 'bad_signature', message: 'The batch signature is not valid.' },
      {
        outcome: 'refused',
        code: 'bad_payload',
        message: 'The batch id does not match its payload.',
      },
    ]);

    const capped = fakeApi([signed()]);
    const d = deps(capped.api, {
      caps: { maxPayoutGrains: 1n, maxBatchGrains: 1n, maxDailyGrains: 1n },
    });
    expect(await runOnce(d)).toBe('refused');
    expect(capped.reports[0]?.report).toMatchObject({ code: 'over_payout_cap' });

    const poor = fakeApi([signed()], [coin(1, 1_000_000n)]);
    const pd = deps(poor.api);
    expect(await runOnce(pd)).toBe('refused');
    expect(poor.reports[0]?.report).toMatchObject({ code: 'insufficient_funds' });
    expect(pd.journal.get(BATCH_ID)).toBeUndefined();
  });

  it('lets unexpected errors through without reporting, so the next poll retries', async () => {
    const down = fakeApi([signed()]);
    down.api.utxos = () => Promise.reject(new Error('network down'));
    await expect(runOnce(deps(down.api))).rejects.toThrow('network down');
    expect(down.reports).toEqual([]);

    const junk = fakeApi([signed()], [{ ...coin(1, 1n), valueGrains: 'abc' }]);
    await expect(runOnce(deps(junk.api))).rejects.toThrow(SyntaxError);
    expect(junk.reports).toEqual([]);
  });

  it('uses the real clock by default', async () => {
    const { api } = fakeApi([signed({ expiresAt: '2099-01-01T00:00:00.000Z' })]);
    const d = deps(api, { maxFeeRate: 1_000n }); // above the API's 500: the estimate is used
    delete d.now;
    expect(await runOnce(d)).toBe('signed');
    expect(d.journal.get(BATCH_ID)?.feeGrains).toBe(
      (BigInt(estimateVsize(1, 3)) * 500n).toString(),
    );
  });
});

describe('parseSignerEnv', () => {
  const base = {
    SIGNER_API_URL: 'https://api.example',
    SIGNER_API_TOKEN: 't'.repeat(40),
    SIGNER_BATCH_PUBLIC_KEY: Buffer.from(publicKey).toString('base64'),
    PEARL_NETWORK: 'regtest',
  };

  it('reads the mnemonic from the environment (then forgets it) or from a file', () => {
    const src: Record<string, string | undefined> = { ...base, SIGNER_MNEMONIC: MNEMONIC };
    const env = parseSignerEnv(src);
    expect(env.mnemonic).toBe(MNEMONIC);
    expect(env.SIGNER_MAX_PAYOUT_PRL).toBe(1000n * 100_000_000n);
    expect(env.SIGNER_MAX_FEE_RATE).toBe(100n);
    expect(src.SIGNER_MNEMONIC).toBeUndefined();

    const file = join(mkdtempSync(join(tmpdir(), 'signer-')), 'mnemonic');
    writeFileSync(file, `${MNEMONIC}\n`);
    expect(
      parseSignerEnv({ ...base, SIGNER_MNEMONIC_FILE: file, SIGNER_MAX_BATCH_PRL: '2.5' }),
    ).toMatchObject({
      mnemonic: MNEMONIC,
      SIGNER_MAX_BATCH_PRL: 250_000_000n,
    });
  });

  it('names bad variables without echoing values', () => {
    expect(() => parseSignerEnv({ ...base })).toThrow(/SIGNER_MNEMONIC\(_FILE\)/);
    expect(() => parseSignerEnv({ ...base, SIGNER_MNEMONIC: 'not a mnemonic' })).toThrow(
      /not a valid BIP-39/,
    );
    let msg = '';
    try {
      parseSignerEnv({
        ...base,
        SIGNER_API_TOKEN: 'short-secret',
        SIGNER_MAX_DAILY_PRL: 'lots',
        SIGNER_MNEMONIC: MNEMONIC,
      });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/SIGNER_API_TOKEN/);
    expect(msg).toMatch(/SIGNER_MAX_DAILY_PRL: must be a PRL amount/);
    expect(msg).not.toContain('short-secret');
    expect(msg).not.toContain('abandon');
  });
});
