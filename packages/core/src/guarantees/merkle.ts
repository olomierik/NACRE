/**
 * Merkle claims. Settlement stores one root per guarantee and epoch; a buyer (or a relayer)
 * claims with a proof, so gas stays flat whatever the number of buyers.
 *
 * Leaves follow OpenZeppelin's StandardMerkleTree encoding, which Settlement checks with
 * MerkleProof.verify (sorted-pair hashing):
 *   leaf = keccak256(bytes.concat(keccak256(abi.encode(guaranteeId, epoch, buyer, amount))))
 */
import { concatHex, encodeAbiParameters, hashTypedData, keccak256, type Hex } from 'viem';

export function payoutLeaf(guaranteeId: bigint, epoch: number, buyer: string, amount: bigint): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint256' }],
      [guaranteeId, BigInt(epoch), buyer as Hex, amount],
    ),
  );
  return keccak256(inner);
}

function hashPair(a: Hex, b: Hex): Hex {
  return BigInt(a) < BigInt(b) ? keccak256(concatHex([a, b])) : keccak256(concatHex([b, a]));
}

export interface MerkleTree {
  root: Hex;
  proof(leaf: Hex): Hex[];
}

/** Builds a sorted-pair tree. Leaves are de-duplicated and sorted, so order does not matter. */
export function buildMerkleTree(leaves: readonly Hex[]): MerkleTree {
  const sorted = [...new Set(leaves.map((l) => l.toLowerCase() as Hex))].sort((a, b) =>
    BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0,
  );
  if (sorted.length === 0) return { root: `0x${'0'.repeat(64)}`, proof: () => [] };
  const layers: Hex[][] = [sorted];
  while ((layers[layers.length - 1]?.length ?? 0) > 1) {
    const prev = layers[layers.length - 1] ?? [];
    const next: Hex[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      const a = prev[i] as Hex;
      const b = prev[i + 1];
      next.push(b === undefined ? a : hashPair(a, b));
    }
    layers.push(next);
  }
  const root = layers[layers.length - 1]?.[0] as Hex;
  return {
    root,
    proof(leaf: Hex): Hex[] {
      let idx = sorted.indexOf(leaf.toLowerCase() as Hex);
      if (idx < 0) throw new Error('Leaf is not in the tree');
      const out: Hex[] = [];
      for (let l = 0; l < layers.length - 1; l++) {
        const layer = layers[l] ?? [];
        const sib = idx % 2 === 0 ? layer[idx + 1] : layer[idx - 1];
        if (sib !== undefined) out.push(sib);
        idx = Math.floor(idx / 2);
      }
      return out;
    },
  };
}

export function verifyMerkleProof(leaf: Hex, proof: readonly Hex[], root: Hex): boolean {
  let h = leaf.toLowerCase() as Hex;
  for (const p of proof) h = hashPair(h, p.toLowerCase() as Hex);
  return h === root.toLowerCase();
}

export interface PayoutTree {
  root: Hex;
  total: bigint;
  entries: { buyer: string; amount: bigint; proof: Hex[] }[];
}

/** The tree for one guarantee's epoch, with every buyer's proof. */
export function buildPayoutTree(
  guaranteeId: bigint,
  epoch: number,
  payouts: ReadonlyMap<string, bigint>,
): PayoutTree {
  const rows = [...payouts].map(([buyer, amount]) => ({
    buyer,
    amount,
    leaf: payoutLeaf(guaranteeId, epoch, buyer, amount),
  }));
  const tree = buildMerkleTree(rows.map((r) => r.leaf));
  return {
    root: tree.root,
    total: rows.reduce((n, r) => n + r.amount, 0n),
    entries: rows.map((r) => ({ buyer: r.buyer, amount: r.amount, proof: tree.proof(r.leaf) })),
  };
}

/** What monitors sign over an epoch root (checked by Settlement.submitEpochRoot). */
export const EPOCH_ROOT_TYPES = {
  EpochRoot: [
    { name: 'guaranteeId', type: 'uint256' },
    { name: 'epoch', type: 'uint256' },
    { name: 'root', type: 'bytes32' },
    { name: 'total', type: 'uint256' },
    { name: 'coveredVolume', type: 'uint256' },
  ],
} as const;

export function settlementDomain(chainId: number, settlement: Hex) {
  return {
    name: 'BondedSettlement',
    version: '1',
    chainId,
    verifyingContract: settlement,
  } as const;
}

export interface EpochRootMessage {
  guaranteeId: bigint;
  epoch: bigint;
  root: Hex;
  total: bigint;
  coveredVolume: bigint;
}

export function epochRootDigest(chainId: number, settlement: Hex, m: EpochRootMessage): Hex {
  return hashTypedData({
    domain: settlementDomain(chainId, settlement),
    types: EPOCH_ROOT_TYPES,
    primaryType: 'EpochRoot',
    message: m,
  });
}
