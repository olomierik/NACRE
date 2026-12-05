import { describe, expect, it } from 'vitest';
import { networkHeightFromPeers, nodeIsSynced } from './sync-status.js';

describe('networkHeightFromPeers', () => {
  it('takes the median of each peer’s best known height', () => {
    expect(
      networkHeightFromPeers([
        { startingheight: 152_900, currentheight: 152_904 },
        { startingheight: 152_903 },
        { startingheight: 152_800, currentheight: 152_902 },
      ]),
    ).toBe(152_903);
  });

  it('is not moved by one peer claiming a huge height', () => {
    expect(
      networkHeightFromPeers([
        { startingheight: 152_904 },
        { startingheight: 152_904 },
        { startingheight: 9_999_999 },
      ]),
    ).toBe(152_904);
  });

  it('takes the lower middle of an even count', () => {
    expect(networkHeightFromPeers([{ startingheight: 10 }, { startingheight: 20 }])).toBe(10);
  });

  it('ignores peers without a height and returns null when none have one', () => {
    expect(networkHeightFromPeers([])).toBeNull();
    expect(networkHeightFromPeers([{ startingheight: 0 }, {}])).toBeNull();
    expect(networkHeightFromPeers([{}, { currentheight: 5 }])).toBe(5);
  });
});

describe('nodeIsSynced', () => {
  it('is false while the node is far behind the network', () => {
    expect(nodeIsSynced(30_000, 152_904, 'mainnet')).toBe(false);
  });

  it('allows a couple of blocks of announcement lag', () => {
    expect(nodeIsSynced(152_902, 152_904, 'mainnet')).toBe(true);
    expect(nodeIsSynced(152_901, 152_904, 'mainnet')).toBe(false);
    expect(nodeIsSynced(152_905, 152_904, 'mainnet')).toBe(true);
  });

  it('is false without a node height, or without peers outside regtest', () => {
    expect(nodeIsSynced(null, 100, 'mainnet')).toBe(false);
    expect(nodeIsSynced(100, null, 'mainnet')).toBe(false);
    expect(nodeIsSynced(100, null, 'testnet')).toBe(false);
  });

  it('trusts the node on regtest, which has no peers', () => {
    expect(nodeIsSynced(5, null, 'regtest')).toBe(true);
  });
});
