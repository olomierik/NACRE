import { WalletAccount, CHANGE, RECEIVE, encodeAddress, planTransaction } from '../../src/index.js';

/** Shared by the fixture generator and the test: a regtest wallet from the public BIP-39
 *  test mnemonic spends two coins to a Taproot and a P2MR address, with change. */
export const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const AUX_RAND = new Uint8Array(32); // deterministic Schnorr nonces for the fixture

export function scenario() {
  const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
  const a0 = account.address(RECEIVE, 0);
  const c3 = account.address(CHANGE, 3);
  const plan = planTransaction({
    network: 'regtest',
    utxos: [
      {
        txid: '11'.repeat(32),
        vout: 0,
        valueGrains: 150_000_000n,
        scriptHex: a0.scriptHex,
        chain: 0,
        index: 0,
      },
      {
        txid: '22'.repeat(32),
        vout: 3,
        valueGrains: 70_000_000n,
        scriptHex: account.address(RECEIVE, 5).scriptHex,
        chain: 0,
        index: 5,
      },
    ],
    recipients: [
      {
        address: 'rprl1p90h6z3p36n9hrzy7580h5l429uwchyg8uc9sz4jwzhdtuhqdl5eq9v4cv4',
        grains: 180_000_000n,
      },
      { address: encodeAddress(2, new Uint8Array(32).fill(0xab), 'regtest'), grains: 25_000_000n },
    ],
    feeRate: 3n,
    change: { address: c3.address, chain: CHANGE, index: 3 },
    changePosition: 'last',
  });
  return { account, plan };
}

/** The quantum-resistant case: the same wallet spends one Taproot coin and two P2MR coins
 *  (a receive and a change address) to a Taproot and a P2MR address, with P2MR change. */
export function p2mrScenario() {
  const account = WalletAccount.fromMnemonic(MNEMONIC, 'regtest');
  const t1 = account.address(RECEIVE, 1);
  const p0 = account.address(RECEIVE, 0, 'p2mr');
  const pc2 = account.address(CHANGE, 2, 'p2mr');
  const pc4 = account.address(CHANGE, 4, 'p2mr');
  const plan = planTransaction({
    network: 'regtest',
    utxos: [
      {
        txid: '33'.repeat(32),
        vout: 1,
        valueGrains: 40_000_000n,
        scriptHex: t1.scriptHex,
        chain: 0,
        index: 1,
      },
      {
        txid: '44'.repeat(32),
        vout: 0,
        valueGrains: 120_000_000n,
        scriptHex: p0.scriptHex,
        chain: 0,
        index: 0,
      },
      {
        txid: '55'.repeat(32),
        vout: 2,
        valueGrains: 65_000_000n,
        scriptHex: pc2.scriptHex,
        chain: 1,
        index: 2,
      },
    ],
    recipients: [
      {
        address: 'rprl1p90h6z3p36n9hrzy7580h5l429uwchyg8uc9sz4jwzhdtuhqdl5eq9v4cv4',
        grains: 200_000_000n,
      },
      { address: encodeAddress(2, new Uint8Array(32).fill(0xcd), 'regtest'), grains: 10_000_000n },
    ],
    feeRate: 4n,
    change: { address: pc4.address, chain: CHANGE, index: 4 },
    changePosition: 'last',
  });
  return { account, plan };
}
