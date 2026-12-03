import { ed25519 } from '@noble/curves/ed25519.js';
import { RECEIVE, WalletAccount } from '@nacre/wallet-core';
import { PAYOUT_BATCH_KIND, type PayoutBatchPayload } from '@nacre/shared';

// Public BIP-39 test vector: test funds on regtest only.
export const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const hot = WalletAccount.fromMnemonic(MNEMONIC, 'regtest', 0);
const miners = WalletAccount.fromMnemonic(MNEMONIC, 'regtest', 1);
export const minerAddress = (i: number) => miners.address(RECEIVE, i).address;

export const secretKey = ed25519.utils.randomSecretKey();
export const publicKey = ed25519.getPublicKey(secretKey);
export const NOW = new Date('2026-12-07T10:00:00Z');

export const ids = [
  '01938a00-0000-7000-8000-000000000001',
  '01938a00-0000-7000-8000-000000000002',
  '01938a00-0000-7000-8000-000000000003',
];
export const BATCH_ID = '01938a00-0000-7000-8000-0000000000b1';

export function payload(over: Partial<PayoutBatchPayload> = {}): PayoutBatchPayload {
  const payouts = over.payouts ?? [
    { id: ids[0] ?? '', address: minerAddress(0), grains: '150000000' },
    { id: ids[1] ?? '', address: minerAddress(1), grains: '25000000' },
  ];
  return {
    v: 1,
    kind: PAYOUT_BATCH_KIND,
    batchId: BATCH_ID,
    network: 'regtest',
    approvedAt: '2026-12-07T09:00:00.000Z',
    expiresAt: '2026-12-10T09:00:00.000Z',
    usdMicrosPerPrl: '250000',
    payouts,
    totalGrains: payouts.reduce((s, p) => s + BigInt(p.grains), 0n).toString(),
    ...over,
  };
}

export function signText(text: string, key = secretKey): string {
  return Buffer.from(ed25519.sign(new TextEncoder().encode(text), key)).toString('base64');
}

export function signed(over: Partial<PayoutBatchPayload> = {}) {
  const text = JSON.stringify(payload(over));
  return { batchId: over.batchId ?? BATCH_ID, payload: text, signature: signText(text) };
}
