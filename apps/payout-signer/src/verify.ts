import { ed25519 } from '@noble/curves/ed25519.js';
import { checkAddress, DUST_THRESHOLD, type PearlNetwork } from '@nacre/wallet-core';
import { payoutBatchPayloadSchema, type PayoutBatchPayload } from '@nacre/shared';
import { SignerRefusal } from './errors.js';

/**
 * Checks a batch before anything else looks at it: the API's Ed25519 signature over the
 * exact payload text, then its shape, network, expiry, totals, and every address.
 */
export function verifyBatch(
  payloadText: string,
  signatureBase64: string,
  opts: { publicKey: Uint8Array; network: PearlNetwork; now: Date },
): PayoutBatchPayload {
  let valid = false;
  try {
    valid = ed25519.verify(
      new Uint8Array(Buffer.from(signatureBase64, 'base64')),
      new TextEncoder().encode(payloadText),
      opts.publicKey,
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new SignerRefusal('bad_signature', 'The batch signature is not valid.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    throw new SignerRefusal('bad_payload', 'The batch is not valid JSON.');
  }
  const result = payoutBatchPayloadSchema.safeParse(parsed);
  if (!result.success) throw new SignerRefusal('bad_payload', 'The batch is malformed.');
  const batch = result.data;

  if (batch.network !== opts.network) {
    throw new SignerRefusal('wrong_network', `The batch is for ${batch.network}.`);
  }
  if (new Date(batch.expiresAt).getTime() <= opts.now.getTime()) {
    throw new SignerRefusal('expired', 'The batch approval has expired.');
  }
  const ids = new Set<string>();
  let total = 0n;
  for (const p of batch.payouts) {
    if (ids.has(p.id)) throw new SignerRefusal('bad_payload', 'A payout appears twice.');
    ids.add(p.id);
    const check = checkAddress(p.address, opts.network);
    if (!check.ok || check.address !== p.address) {
      throw new SignerRefusal('bad_address', `Payout ${p.id} has an invalid address.`);
    }
    const grains = BigInt(p.grains);
    if (grains < DUST_THRESHOLD) {
      throw new SignerRefusal('dust', `Payout ${p.id} is below the dust limit.`);
    }
    total += grains;
  }
  if (total !== BigInt(batch.totalGrains)) {
    throw new SignerRefusal('bad_payload', 'The batch total does not match its payouts.');
  }
  return batch;
}
