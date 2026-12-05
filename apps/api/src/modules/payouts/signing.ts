import { ed25519 } from '@noble/curves/ed25519.js';

/**
 * Payout batches are signed with Ed25519 (@noble/curves, CLAUDE.md rule 3). The API holds
 * the 32-byte seed (PAYOUT_BATCH_SIGNING_KEY); the payout signer holds only the public key,
 * so it pays nothing that did not come from the API, even if its connection or the
 * database is tampered with.
 */
export interface BatchSigner {
  publicKeyBase64: string;
  sign(payload: string): string;
}

export function createBatchSigner(seedBase64: string): BatchSigner {
  const seed = new Uint8Array(Buffer.from(seedBase64, 'base64'));
  if (seed.length !== 32) throw new Error('PAYOUT_BATCH_SIGNING_KEY must be 32 bytes');
  const publicKey = ed25519.getPublicKey(seed);
  return {
    publicKeyBase64: Buffer.from(publicKey).toString('base64'),
    sign(payload: string): string {
      return Buffer.from(ed25519.sign(new TextEncoder().encode(payload), seed)).toString('base64');
    },
  };
}
