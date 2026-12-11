import { describe, expect, it } from 'vitest';
import {
  CHAINS,
  NETWORKS,
  addressEquals,
  explorerTxUrl,
  findStablecoin,
  getChain,
  isCaip2,
  isCaip2Pattern,
  matchNetwork,
  parseCaip2,
  resolveNetwork,
} from '../src/index.js';

describe('CAIP-2', () => {
  it('validates ids and patterns', () => {
    expect(isCaip2('eip155:8453')).toBe(true);
    expect(isCaip2(NETWORKS.solana)).toBe(true);
    expect(isCaip2('eip155')).toBe(false);
    expect(isCaip2('eip155:*')).toBe(false);
    expect(isCaip2Pattern('eip155:*')).toBe(true);
    expect(parseCaip2('eip155:137')).toEqual({ namespace: 'eip155', reference: '137' });
    expect(() => parseCaip2('nope')).toThrow();
  });

  it('matches wildcards', () => {
    expect(matchNetwork('eip155:*', 'eip155:8453')).toBe(true);
    expect(matchNetwork('eip155:*', NETWORKS.solana)).toBe(false);
    expect(matchNetwork('*', NETWORKS.solana)).toBe(true);
    expect(matchNetwork('eip155:8453', 'eip155:84532')).toBe(false);
  });

  it('resolves slugs and has unique ids', () => {
    expect(resolveNetwork('base-sepolia')).toBe('eip155:84532');
    expect(resolveNetwork('eip155:1')).toBe('eip155:1');
    expect(() => resolveNetwork('narnia')).toThrow();
    expect(new Set(CHAINS.map((c) => c.id)).size).toBe(CHAINS.length);
    expect(getChain('eip155:42161')?.name).toBe('Arbitrum One');
  });

  it('covers Base, Arbitrum, Polygon and Solana mainnets', () => {
    for (const id of [NETWORKS.base, NETWORKS.arbitrum, NETWORKS.polygon, NETWORKS.solana]) {
      expect(getChain(id)?.testnet).toBe(false);
    }
  });

  it('compares addresses per namespace', () => {
    expect(addressEquals('eip155:1', '0xABC', '0xabc')).toBe(true);
    expect(addressEquals(NETWORKS.solana, 'AbC', 'abc')).toBe(false);
    expect(
      findStablecoin(NETWORKS.solanaDevnet, '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'),
    ).toBeDefined();
    expect(findStablecoin('eip155:999999', '0x')).toBeUndefined();
  });

  it('builds explorer links', () => {
    expect(explorerTxUrl('eip155:8453', '0xabc')).toBe('https://basescan.org/tx/0xabc');
    expect(explorerTxUrl('eip155:999999', '0xabc')).toBeUndefined();
  });
});
