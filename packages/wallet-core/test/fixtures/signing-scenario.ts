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
