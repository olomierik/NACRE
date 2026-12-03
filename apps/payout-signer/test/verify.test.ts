import { ed25519 } from '@noble/curves/ed25519.js';
import { describe, expect, it } from 'vitest';
import { SignerRefusal, verifyBatch } from '../src/index.js';
import { ids, minerAddress, NOW, payload, publicKey, signed, signText } from './helpers.js';

const opts = { publicKey, network: 'regtest' as const, now: NOW };
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof SignerRefusal ? e.code : `other: ${String(e)}`;
  }
  return 'none';
};

describe('verifyBatch', () => {
  it('accepts a batch the API signed', () => {
    const b = signed();
    expect(verifyBatch(b.payload, b.signature, opts)).toEqual(payload());
  });

  it('refuses a bad or foreign signature, or a changed payload', () => {
    const b = signed();
    const other = ed25519.getPublicKey(ed25519.utils.randomSecretKey());
    expect(refusal(() => verifyBatch(b.payload, b.signature, { ...opts, publicKey: other }))).toBe(
      'bad_signature',
    );
    expect(
      refusal(() => verifyBatch(b.payload.replace('150000000', '950000000'), b.signature, opts)),
    ).toBe('bad_signature');
    expect(refusal(() => verifyBatch(b.payload, 'not base64 at all', opts))).toBe('bad_signature');
    // A malformed public key makes the library throw; still a refusal.
    expect(
      refusal(() => verifyBatch(b.payload, b.signature, { ...opts, publicKey: new Uint8Array(3) })),
    ).toBe('bad_signature');
  });

  it('refuses signed text that is not a valid batch', () => {
    expect(refusal(() => verifyBatch('{nope', signText('{nope'), opts))).toBe('bad_payload');
    const text = JSON.stringify({ ...payload(), extra: 1 });
    expect(refusal(() => verifyBatch(text, signText(text), opts))).toBe('bad_payload');
  });

  it('refuses the wrong network, an expired approval, and inconsistent totals', () => {
    const net = signed({ network: 'mainnet' });
    expect(refusal(() => verifyBatch(net.payload, net.signature, opts))).toBe('wrong_network');
    const old = signed({ expiresAt: NOW.toISOString() });
    expect(refusal(() => verifyBatch(old.payload, old.signature, opts))).toBe('expired');
    const total = signed({ totalGrains: '1' });
    expect(refusal(() => verifyBatch(total.payload, total.signature, opts))).toBe('bad_payload');
  });

  it('refuses duplicate payouts, bad addresses and dust', () => {
    const p = { id: ids[0] ?? '', address: minerAddress(0), grains: '100000' };
    const dup = signed({ payouts: [p, p] });
    expect(refusal(() => verifyBatch(dup.payload, dup.signature, opts))).toBe('bad_payload');
    const wrongNet = signed({
      payouts: [
        { ...p, address: 'prl1p8wpt9v4frpf3tkn0srd97pksgsxc5hs52lafxwru9kgeephvs7rqq9xvnek' },
      ],
    });
    expect(refusal(() => verifyBatch(wrongNet.payload, wrongNet.signature, opts))).toBe(
      'bad_address',
    );
    const upper = signed({ payouts: [{ ...p, address: minerAddress(0).toUpperCase() }] });
    expect(refusal(() => verifyBatch(upper.payload, upper.signature, opts))).toBe('bad_address');
    const dust = signed({ payouts: [{ ...p, grains: '332' }] });
    expect(refusal(() => verifyBatch(dust.payload, dust.signature, opts))).toBe('dust');
  });
});
