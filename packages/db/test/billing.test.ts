import { encodeAbiParameters, encodeEventTopics, erc20Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { usdcPaidTo, type ReceiptView } from '../src/billing.js';

const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const TREASURY = '0x1111111111111111111111111111111111111111';
const PAYER = '0x2222222222222222222222222222222222222222';
const OTHER = '0x3333333333333333333333333333333333333333';

function transfer(token: string, from: string, to: string, value: bigint): Log {
  return {
    address: token as `0x${string}`,
    topics: encodeEventTopics({
      abi: erc20Abi,
      eventName: 'Transfer',
      args: { from: from as `0x${string}`, to: to as `0x${string}` },
    }) as [`0x${string}`, ...`0x${string}`[]],
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
  };
}

const receipt = (logs: Log[]): ReceiptView => ({ status: 'success', logs });

describe('plan payments', () => {
  it('counts only USDC sent from the signed-in wallet to the treasury', () => {
    const r = receipt([
      transfer(USDC_BASE, PAYER, TREASURY, 29_000_000n),
      // Someone else paying the treasury in the same transaction: not the payer's.
      transfer(USDC_BASE, OTHER, TREASURY, 1_000_000_000n),
      // A different token with the same Transfer event: ignored.
      transfer('0x4200000000000000000000000000000000000006', PAYER, TREASURY, 10n ** 20n),
      // USDC to another address: ignored.
      transfer(USDC_BASE, PAYER, OTHER, 5_000_000n),
    ]);
    expect(usdcPaidTo(8453, r, TREASURY, PAYER)).toBe(29_000_000n);
    expect(
      usdcPaidTo(8453, r, TREASURY.toUpperCase().replace('0X', '0x'), PAYER.toLowerCase()),
    ).toBe(29_000_000n);
  });

  it('pays nothing on a chain that does not take plan payments', () => {
    const r = receipt([transfer(USDC_BASE, PAYER, TREASURY, 29_000_000n)]);
    expect(usdcPaidTo(1, r, TREASURY, PAYER)).toBe(0n);
  });
});
