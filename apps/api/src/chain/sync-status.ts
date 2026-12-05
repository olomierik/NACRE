/**
 * Whether our Pearl node has caught up with the network.
 *
 * pearld's `getblockchaininfo` can't tell us: it reports `headers` equal to `blocks` and never
 * sets `initialblockdownload` (pearl-research-labs/pearl@81327bd node/rpcserver.go
 * `handleGetBlockChainInfo`), and its own "current" rule (past the last checkpoint, tip under
 * 24 hours old; node/blockchain/chain.go `isCurrentAt`) is too loose for wallet balances. So we
 * compare against what connected peers report in `getpeerinfo`: `startingheight` (from their
 * version message) and `currentheight` (raised as they announce blocks)
 * (node/btcjson/chainsvrresults.go `GetPeerInfoResult`, node/peer/peer.go).
 */

export interface PeerHeights {
  startingheight?: number;
  currentheight?: number;
}

/** Blocks the node may trail the network by and still count as synced (announcement lag). */
export const SYNC_TOLERANCE_BLOCKS = 2;

/**
 * The network's height as the median of the peers' best known heights, so one peer can't
 * move it. Null when no peer reports a height.
 */
export function networkHeightFromPeers(peers: readonly PeerHeights[]): number | null {
  const heights = peers
    .map((p) => Math.max(p.startingheight ?? 0, p.currentheight ?? 0))
    .filter((h) => Number.isInteger(h) && h > 0)
    .sort((a, b) => a - b);
  if (heights.length === 0) return null;
  return heights[Math.floor((heights.length - 1) / 2)] ?? null;
}

/**
 * True when the node is within the tolerance of the network height. With no peer heights the
 * node can't know, so it counts as not synced — except on regtest, where the node is the
 * whole network.
 */
export function nodeIsSynced(
  nodeHeight: number | null,
  networkHeight: number | null,
  network: string,
): boolean {
  if (nodeHeight === null) return false;
  if (network === 'regtest') return true;
  if (networkHeight === null) return false;
  return nodeHeight >= networkHeight - SYNC_TOLERANCE_BLOCKS;
}
