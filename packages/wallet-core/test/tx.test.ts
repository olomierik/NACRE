import { hex } from '@scure/base';
import { HDKey } from '@scure/bip32';
import { Transaction } from '@scure/btc-signer';
import { describe, expect, it } from 'vitest';
import {
  CHANGE,
  DUST_THRESHOLD,
  MAX_GRAINS,
  RECEIVE,
  WalletAccount,
  WalletError,
  decodeTransaction,
  encodeAddress,
  estimateVsize,
  estimateWeight,
  mnemonicToSeed,
  planSweep,
  planTransaction,
  scriptType,
  signPlan,
  type InputKey,
  type PlanOptions,
  type Utxo,
} from '../src/index.js';
import { AUX_RAND, MNEMONIC, p2mrScenario, scenario } from './fixtures/signing-scenario.js';
import signedP2mrFixture from './vectors/signed-p2mr-tx.json' with { type: 'json' };
import signedFixture from './vectors/signed-tx.json' with { type: 'json' };

const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
const DEST = 'rprl1p90h6z3p36n9hrzy7580h5l429uwchyg8uc9sz4jwzhdtuhqdl5eq9v4cv4';
const change = { ...account.address(CHANGE, 0), chain: CHANGE };
const coin = (n: number, valueGrains: bigint, index = n): Utxo => ({
  txid: n.toString(16).padStart(64, '0'),
  vout: 0,
  valueGrains,
  scriptHex: account.address(RECEIVE, index).scriptHex,
  chain: RECEIVE,
  index,
});
const opts = (o: Partial<PlanOptions> = {}): PlanOptions => ({
  network: 'regtest',
  utxos: [coin(1, 100_000n), coin(2, 500_000n), coin(3, 200_000n)],
  recipients: [{ address: DEST, grains: 300_000n }],
  feeRate: 2n,
  change,
  changePosition: 'last',
  ...o,
});
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof WalletError ? e.code : String(e);
  }
  return 'no error';
};

describe('signing (checked by Pearl’s consensus code)', () => {
  it('reproduces the transaction Pearl’s script engine verified, byte for byte', () => {
    const { account: a, plan } = scenario();
    expect(plan.outputs.map((o) => [o.address.slice(0, 6), o.grains, o.change !== null])).toEqual([
      ['rprl1p', 180_000_000n, false],
      ['rprl1z', 25_000_000n, false],
      ['rprl1p', 14_999_235n, true],
    ]);
    const signed = a.signTransaction(plan, { auxRand: AUX_RAND });
    expect(signed).toEqual({
      hex: signedFixture.hex,
      txid: signedFixture.txid,
      feeGrains: BigInt(signedFixture.feeGrains),
      vsize: signedFixture.vsize,
    });
    expect(signed.feeGrains).toBe(BigInt(signed.vsize) * 3n);
    expect(signed.hex.startsWith('01000000')).toBe(true); // version 1, like the official wallet
  });

  it('size and fee estimates are exact for real signatures', () => {
    for (const recipients of [1, 2, 5]) {
      const plan = planTransaction(
        opts({
          utxos: [coin(1, 10_000_000n), coin(2, 20_000_000n)],
          recipients: Array.from({ length: recipients }, () => ({
            address: DEST,
            grains: 12_000_000n / BigInt(recipients),
          })),
          changePosition: 'random',
        }),
      );
      const signed = account.signTransaction(plan); // random aux nonces
      expect(signed.vsize).toBe(plan.vsize);
      expect(signed.feeGrains).toBe(plan.feeGrains);
      expect(signed.feeGrains).toBe(BigInt(plan.vsize) * plan.feeRate);
    }
  });
});

describe('planTransaction', () => {
  it('uses the largest coins first and returns change', () => {
    const plan = planTransaction(opts());
    expect(plan.inputs.map((i) => i.valueGrains)).toEqual([500_000n]);
    expect(plan.vsize).toBe(estimateVsize(1, 2));
    expect(plan.feeGrains).toBe(BigInt(plan.vsize) * 2n);
    expect(plan.sendGrains).toBe(300_000n);
    expect(plan.changeGrains).toBe(500_000n - 300_000n - plan.feeGrains);
    expect(plan.outputs[1]).toMatchObject({
      address: change.address,
      change: { chain: 1, index: 0 },
    });
  });

  it('adds more coins when needed, in a stable order', () => {
    const plan = planTransaction(opts({ recipients: [{ address: DEST, grains: 650_000n }] }));
    expect(plan.inputs.map((i) => i.valueGrains)).toEqual([500_000n, 200_000n]);
    const tie = planTransaction(opts({ utxos: [coin(5, 400_000n), coin(4, 400_000n)] }));
    expect(tie.inputs[0]?.txid).toBe(coin(4, 1n).txid);
    const sameTx = planTransaction(
      opts({
        utxos: [
          { ...coin(4, 400_000n), vout: 2 },
          { ...coin(4, 400_000n), vout: 1 },
        ],
      }),
    );
    expect(sameTx.inputs[0]?.vout).toBe(1);
  });

  it('gives sub-dust change to the fee instead of creating a dust output', () => {
    const feeNoChange = BigInt(estimateVsize(1, 1)) * 2n;
    const plan = planTransaction(opts({ utxos: [coin(1, 300_000n + feeNoChange + 100n)] }));
    expect(plan.outputs).toHaveLength(1);
    expect(plan.changeGrains).toBe(0n);
    expect(plan.feeGrains).toBe(feeNoChange + 100n);
  });

  it('puts change at a random position by default', () => {
    const positions = new Set<number>();
    for (let i = 0; i < 64; i++) {
      const plan = planTransaction(opts({ changePosition: undefined as never }));
      positions.add(plan.outputs.findIndex((o) => o.change));
    }
    expect(positions).toEqual(new Set([0, 1]));
  });

  it('never selects immature coins', () => {
    const plan = planTransaction(
      opts({ utxos: [{ ...coin(9, 9_000_000n), spendable: false }, coin(1, 400_000n)] }),
    );
    expect(plan.inputs.map((i) => i.valueGrains)).toEqual([400_000n]);
  });

  it('reports insufficient funds with the amounts involved', () => {
    try {
      planTransaction(opts({ recipients: [{ address: DEST, grains: 900_000n }] }));
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({
        code: 'insufficient_funds',
        details: { availableGrains: '800000' },
      });
      expect(BigInt((e as WalletError).details?.neededGrains ?? 0)).toBeGreaterThan(900_000n);
    }
    expect(code(() => planTransaction(opts({ utxos: [] })))).toBe('insufficient_funds');
  });

  it('validates recipients, change, amounts and fee rates', () => {
    expect(code(() => planTransaction(opts({ recipients: [] })))).toBe('no_recipients');
    expect(
      code(() =>
        planTransaction(opts({ recipients: [{ address: DEST, grains: DUST_THRESHOLD - 1n }] })),
      ),
    ).toBe('dust_output');
    expect(
      code(() =>
        planTransaction(opts({ recipients: [{ address: DEST, grains: DUST_THRESHOLD }] })),
      ),
    ).not.toBe('dust_output');
    expect(
      code(() =>
        planTransaction(
          opts({
            recipients: [{ address: '0x52908400098527886E0F7030069857D2E4169EE7', grains: 1000n }],
          }),
        ),
      ),
    ).toBe('invalid_address');
    expect(
      code(() =>
        planTransaction(opts({ recipients: [{ address: DEST, grains: MAX_GRAINS + 1n }] })),
      ),
    ).toBe('invalid_amount');
    expect(
      code(() =>
        planTransaction(
          opts({
            recipients: [
              { address: DEST, grains: MAX_GRAINS },
              { address: DEST, grains: MAX_GRAINS },
            ],
          }),
        ),
      ),
    ).toBe('invalid_amount');
    expect(
      code(() =>
        planTransaction(
          opts({
            change: {
              ...change,
              address: 'prl1pr6yuq8u2r95wjzzgpdy8cpnncpl7l8zgy6x5q0367pnc53s2famqg7pt74',
            },
          }),
        ),
      ),
    ).toBe('invalid_address');
    expect(code(() => planTransaction(opts({ feeRate: 0n })))).toBe('invalid_fee_rate');
    expect(code(() => planTransaction(opts({ feeRate: 10_001n })))).toBe('invalid_fee_rate');
    expect(code(() => planTransaction(opts({ feeRate: 10_000n })))).not.toBe('invalid_fee_rate');
  });

  it('rejects malformed or duplicate coins', () => {
    const bad: Partial<Utxo>[] = [
      { txid: 'xyz' },
      { vout: -1 },
      { vout: 1.5 },
      { valueGrains: 0n },
      { valueGrains: MAX_GRAINS + 1n },
      { scriptHex: `5320${'00'.repeat(32)}` }, // witness v3: not a coin this wallet holds
      { chain: 2 as 0 },
      { index: -1 },
    ];
    for (const b of bad) {
      expect(
        code(() => planTransaction(opts({ utxos: [{ ...coin(1, 900_000n), ...b }] }))),
        JSON.stringify(b, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
      ).toBe('invalid_utxo');
    }
    expect(
      code(() => planTransaction(opts({ utxos: [coin(1, 900_000n), coin(1, 900_000n)] }))),
    ).toBe('invalid_utxo');
  });

  it('refuses non-standard (too heavy) transactions', () => {
    const base = coin(0, 2_000n, 0);
    const many = Array.from({ length: 2000 }, (_, i) => ({
      ...base,
      txid: (i + 1).toString(16).padStart(64, '0'),
    }));
    expect(
      code(() =>
        planTransaction(
          opts({ utxos: many, recipients: [{ address: DEST, grains: 3_500_000n }], feeRate: 1n }),
        ),
      ),
    ).toBe('invalid_utxo');
  });
});

describe('planSweep', () => {
  it('sends every spendable coin minus the fee', () => {
    const plan = planSweep({
      network: 'regtest',
      utxos: [coin(1, 100_000n), coin(2, 50_000n), { ...coin(3, 1n), spendable: false }],
      to: DEST,
      feeRate: 3n,
    });
    expect(plan.inputs).toHaveLength(2);
    expect(plan.outputs).toEqual([expect.objectContaining({ address: DEST, change: null })]);
    expect(plan.feeGrains).toBe(BigInt(estimateVsize(2, 1)) * 3n);
    expect(plan.sendGrains).toBe(150_000n - plan.feeGrains);
    expect(account.signTransaction(plan).vsize).toBe(plan.vsize);
  });

  it('fails when nothing is left after the fee', () => {
    expect(
      code(() => planSweep({ network: 'regtest', utxos: [coin(1, 400n)], to: DEST, feeRate: 1n })),
    ).toBe('insufficient_funds');
    expect(code(() => planSweep({ network: 'regtest', utxos: [], to: DEST, feeRate: 1n }))).toBe(
      'insufficient_funds',
    );
    expect(
      code(() => planSweep({ network: 'regtest', utxos: [coin(1, 4000n)], to: DEST, feeRate: 0n })),
    ).toBe('invalid_fee_rate');
  });
});

describe('signing safety', () => {
  it('refuses a coin whose script is not this wallet’s key at the stated path', () => {
    const plan = planTransaction(opts({ utxos: [{ ...coin(1, 900_000n), index: 7 }] }));
    expect(code(() => account.signTransaction(plan))).toBe('key_mismatch');
  });

  it('refuses change that does not go back to this wallet', () => {
    const plan = planTransaction(
      opts({ change: { ...account.address(CHANGE, 4), chain: CHANGE, index: 3 } }),
    );
    expect(code(() => account.signTransaction(plan))).toBe('key_mismatch');
  });

  it('refuses a plan for another network', () => {
    const plan = planTransaction(opts());
    const mainnet = WalletAccount.fromMnemonic(MNEMONIC, 'mainnet');
    expect(code(() => mainnet.signTransaction(plan))).toBe('key_mismatch');
  });

  it('wipes every key it used, even when signing fails', () => {
    const node = HDKey.fromMasterSeed(mnemonicToSeed(MNEMONIC)).derive("m/86'/1'/0'");
    const wiped: string[] = [];
    const keyFor = (chain: 0 | 1, index: number): InputKey => {
      const child = node.deriveChild(chain).deriveChild(index);
      return {
        privateKey: child.privateKey ?? new Uint8Array(32),
        internalKey: (child.publicKey ?? new Uint8Array(33)).slice(1),
        wipe: () => wiped.push(`${String(chain)}/${String(index)}`),
      };
    };
    const ok = planTransaction(opts({ recipients: [{ address: DEST, grains: 650_000n }] }));
    signPlan(ok, keyFor);
    expect(wiped.sort()).toEqual(['0/2', '0/3', '1/0']);
    wiped.length = 0;
    const bad = planTransaction(
      opts({
        utxos: [coin(1, 900_000n), { ...coin(2, 900_000n), index: 9 }],
        recipients: [{ address: DEST, grains: 1_000_000n }],
      }),
    );
    expect(() => signPlan(bad, keyFor)).toThrow(WalletError);
    expect(wiped.length).toBeGreaterThan(0);
  });

  it('signs P2MR destinations', () => {
    const p2mr = encodeAddress(2, new Uint8Array(32).fill(1), 'regtest');
    const signed = account.signTransaction(
      planTransaction(opts({ recipients: [{ address: p2mr, grains: 100_000n }] })),
    );
    expect(signed.hex).toContain(`5220${'01'.repeat(32)}`);
    expect(hex.decode(signed.hex).length).toBeGreaterThan(signed.vsize);
  });
});

describe('size estimates', () => {
  it('matches the segwit weight formula, including large counts', () => {
    expect(estimateVsize(1, 1)).toBe(111); // ceil(444 / 4)
    expect(estimateWeight(1, 2)).toBe(616);
    expect(estimateWeight(253, 1) - estimateWeight(252, 1)).toBe(230 + 8); // 3-byte varint
    expect(estimateWeight(70_000, 1) - estimateWeight(65_535, 1)).toBe(4465 * 230 + 8);
  });
});

describe('decodeTransaction', () => {
  it('reads back the id and outputs of a signed transaction', () => {
    const plan = planTransaction(opts());
    const signed = account.signTransaction(plan, { auxRand: AUX_RAND });
    const decoded = decodeTransaction(signed.hex, 'regtest');
    expect(decoded.txid).toBe(signed.txid);
    expect(decoded.outputs).toEqual(
      plan.outputs.map((o) => ({ address: o.address, grains: o.grains, scriptHex: o.scriptHex })),
    );
  });

  it('reads the byte-for-byte vector Pearl’s script engine verified', () => {
    const decoded = decodeTransaction(signedFixture.hex, 'regtest');
    expect(decoded.txid).toBe(signedFixture.txid);
    expect(decoded.outputs.map((o) => o.grains)).toEqual([180_000_000n, 25_000_000n, 14_999_235n]);
  });

  it('gives null for outputs that are not v1/v2 addresses, and rejects garbage', () => {
    const tx = new Transaction({ allowUnknownOutputs: true });
    tx.addInput({ txid: '11'.repeat(32), index: 0 });
    tx.addOutput({ script: hex.decode('6a0100'), amount: 0n }); // OP_RETURN
    tx.addOutput({ script: account.address(RECEIVE, 0).scriptHex, amount: 5_000n });
    const decoded = decodeTransaction(hex.encode(tx.unsignedTx), 'regtest');
    expect(decoded.outputs).toEqual([
      { address: null, grains: 0n, scriptHex: '6a0100' },
      {
        address: account.address(RECEIVE, 0).address,
        grains: 5_000n,
        scriptHex: account.address(RECEIVE, 0).scriptHex,
      },
    ]);
    expect(code(() => decodeTransaction('00', 'regtest'))).toBe('invalid_transaction');
    expect(code(() => decodeTransaction('zz', 'regtest'))).toBe('invalid_transaction');
  });
});

describe('P2MR (quantum-resistant) coins', () => {
  const pCoin = (n: number, valueGrains: bigint, index = n, chain = RECEIVE): Utxo => ({
    txid: n.toString(16).padStart(64, '0'),
    vout: 0,
    valueGrains,
    scriptHex: account.address(chain, index, 'p2mr').scriptHex,
    chain,
    index,
  });
  const pChange = { ...account.address(CHANGE, 0, 'p2mr'), chain: CHANGE };

  it('reproduces the mixed transaction Pearl’s script engine verified, byte for byte', () => {
    // apps/pool/internal/walletcheck runs this vector through pearld's consensus code in CI.
    const { account: a, plan } = p2mrScenario();
    expect(plan.outputs.map((o) => [o.address.slice(0, 6), o.change !== null])).toEqual([
      ['rprl1p', false],
      ['rprl1z', false],
      ['rprl1z', true],
    ]);
    const signed = a.signTransaction(plan, { auxRand: AUX_RAND });
    expect(signed).toEqual({
      hex: signedP2mrFixture.hex,
      txid: signedP2mrFixture.txid,
      feeGrains: BigInt(signedP2mrFixture.feeGrains),
      vsize: signedP2mrFixture.vsize,
    });
    expect(plan.inputs.map((i) => [i.scriptHex, i.valueGrains.toString()])).toEqual(
      signedP2mrFixture.prevouts.map((p) => [p.scriptHex, p.valueGrains]),
    );
  });

  it('witnesses each P2MR input with [signature, leaf, control block] and no key path', () => {
    const { account: a, plan } = p2mrScenario();
    const tx = Transaction.fromRaw(hex.decode(a.signTransaction(plan).hex), {
      allowUnknownInputs: true,
      allowUnknownOutputs: true,
    });
    plan.inputs.forEach((input, i) => {
      const w = tx.getInput(i).finalScriptWitness ?? [];
      if (scriptType(input.scriptHex) === 'p2mr') {
        expect(w.map((x) => x.length)).toEqual([64, 34, 1]);
        expect(hex.encode(w[2] ?? new Uint8Array())).toBe('c1');
      } else {
        expect(w.map((x) => x.length)).toEqual([64]);
      }
    });
  });

  it('size and fee estimates are exact for real P2MR signatures', () => {
    for (const utxos of [
      [pCoin(1, 10_000_000n)],
      [pCoin(1, 6_000_000n), coin(2, 7_000_000n), pCoin(3, 5_000_000n, 3, CHANGE)],
    ]) {
      const plan = planTransaction(
        opts({
          utxos,
          recipients: [{ address: DEST, grains: 9_000_000n }],
          change: pChange,
          changePosition: 'random',
        }),
      );
      const signed = account.signTransaction(plan);
      expect(signed.vsize).toBe(plan.vsize);
      expect(signed.feeGrains).toBe(BigInt(plan.vsize) * plan.feeRate);
    }
    // A P2MR input carries 37 more witness bytes than a Taproot one.
    expect(estimateWeight(['p2mr'], 1) - estimateWeight(['taproot'], 1)).toBe(37);
    expect(estimateWeight(2, 2)).toBe(estimateWeight(['taproot', 'taproot'], 2));
  });

  it('sweeps P2MR coins', () => {
    const plan = planSweep({
      network: 'regtest',
      utxos: [pCoin(1, 1_000_000n), pCoin(2, 2_000_000n)],
      to: DEST,
      feeRate: 2n,
    });
    expect(plan.vsize).toBe(estimateVsize(['p2mr', 'p2mr'], 1));
    expect(account.signTransaction(plan).vsize).toBe(plan.vsize);
  });

  it('knows which coins it can spend', () => {
    expect(scriptType(`5120${'00'.repeat(32)}`)).toBe('taproot');
    expect(scriptType(`5220${'00'.repeat(32)}`)).toBe('p2mr');
    expect(scriptType(`5320${'00'.repeat(32)}`)).toBeNull();
    expect(scriptType(`5220${'00'.repeat(31)}`)).toBeNull();
  });

  it('refuses a P2MR coin or change claimed at the wrong key', () => {
    const wrongCoin = { ...pCoin(1, 1_000_000n), index: 9 };
    const plan = planSweep({ network: 'regtest', utxos: [wrongCoin], to: DEST, feeRate: 1n });
    expect(code(() => account.signTransaction(plan))).toBe('key_mismatch');

    const ok = planTransaction(
      opts({ utxos: [pCoin(1, 1_000_000n)], change: pChange, changePosition: 'last' }),
    );
    const otherChange = account.address(CHANGE, 1, 'p2mr');
    const tampered = {
      ...ok,
      outputs: ok.outputs.map((o) => (o.change ? { ...o, scriptHex: otherChange.scriptHex } : o)),
    };
    expect(code(() => account.signTransaction(tampered))).toBe('key_mismatch');
    const notOurs = {
      ...ok,
      outputs: ok.outputs.map((o) =>
        o.change ? { ...o, scriptHex: `0014${'00'.repeat(20)}` } : o,
      ),
    };
    expect(code(() => account.signTransaction(notOurs))).toBe('key_mismatch');
    const badInput = { ...ok, inputs: [{ ...ok.inputs[0], scriptHex: '6a' } as Utxo] };
    expect(code(() => account.signTransaction(badInput))).toBe('invalid_utxo');
  });

  it('asks the key provider for the right kind of key', () => {
    const plan = planSweep({
      network: 'regtest',
      utxos: [pCoin(1, 1_000_000n), coin(2, 1_000_000n)],
      to: DEST,
      feeRate: 1n,
    });
    const asked: string[] = [];
    const seed = mnemonicToSeed(MNEMONIC);
    signPlan(plan, (chain, index, type): InputKey => {
      asked.push(type);
      const k = HDKey.fromMasterSeed(seed).derive(
        `m/${type === 'p2mr' ? '360' : '86'}'/1'/0'/${String(chain)}/${String(index)}`,
      );
      return {
        privateKey: k.privateKey as Uint8Array,
        internalKey: (k.publicKey as Uint8Array).slice(1),
        wipe: () => {
          k.wipePrivateData();
        },
      };
    });
    expect(asked.sort()).toEqual(['p2mr', 'taproot']);
  });
});
