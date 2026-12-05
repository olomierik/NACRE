import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { WalletError, outputScript, p2mrSingleKey } from '../src/index.js';

/** BIP-340 tagged hash, written out here so the test does not reuse the code under test. */
function taggedHash(tag: string, msg: Uint8Array): Uint8Array {
  const t = sha256(new TextEncoder().encode(tag));
  const buf = new Uint8Array(64 + msg.length);
  buf.set(t, 0);
  buf.set(t, 32);
  buf.set(msg, 64);
  return sha256(buf);
}

describe('p2mrSingleKey', () => {
  const key = hex.decode('ab'.repeat(32));
  const leaf = p2mrSingleKey(key);

  it('builds the leaf <key> OP_CHECKSIG', () => {
    expect(hex.encode(leaf.leafScript)).toBe(`20${'ab'.repeat(32)}ac`);
  });

  it('commits to the TapLeaf hash of (0xc0, compact size, script), as Pearl does', () => {
    // pearl@81327bd node/txscript/taproot.go TapLeaf.TapHash: leafVersion || varbytes(script)
    const expected = taggedHash('TapLeaf', Uint8Array.of(0xc0, 34, ...leaf.leafScript));
    expect(hex.encode(leaf.root)).toBe(hex.encode(expected));
    expect(hex.encode(leaf.script)).toBe(`5220${hex.encode(expected)}`);
    expect(hex.encode(outputScript(key, 'p2mr'))).toBe(hex.encode(leaf.script));
  });

  it('uses a one-byte control block with the BIP-360 parity bit set', () => {
    expect(hex.encode(leaf.controlBlock)).toBe('c1');
  });

  it('rejects keys that are not 32 bytes', () => {
    expect(() => p2mrSingleKey(new Uint8Array(33))).toThrow(WalletError);
  });
});
