/**
 * AetherVault against the real Uniswap v3 router, USDC, WETH and Chainlink ETH/USD feed on a
 * local fork of Arbitrum One. Needs network access: runs only with FORK_RPC_URL set, e.g.
 *   FORK_RPC_URL=https://arb1.arbitrum.io/rpc pnpm --filter @aetherpay/contracts test
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { erc20Abi, keccak256, encodeAbiParameters, pad, toHex } from 'viem';

// Addresses: see packages/db/src/live.ts (checked on chain 2026-12-11/12).
const ROUTER = '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45';
const USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const WETH = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
const ETH_USD = '0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612';
const USD = 1_000_000n;

describe('AetherVault on an Arbitrum fork', { skip: !process.env.FORK_RPC_URL }, () => {
  it('buys and sells WETH through the real router near the Chainlink price', async () => {
    const { viem, networkHelpers } = await network.create('arbitrumFork');
    const [owner, agent] = await viem.getWalletClients();
    if (!owner || !agent) throw new Error('accounts');
    const vault = await viem.deployContract('AetherVault', [
      agent.account.address,
      ROUTER,
      USDC,
      {
        maxBuy: 1000n * USD,
        maxExposure: 2000n * USD,
        maxDailyVolume: 5000n * USD,
        maxSlippageBps: 100,
        agentMaySell: true,
        maxDailyLossBps: 0,
      },
      [WETH],
      [ETH_USD],
      [7200],
      0n,
      '0x0000000000000000000000000000000000000000',
      0,
    ]);
    // Give the vault 1000 USDC by writing its balance (FiatTokenV2_2 balances live in slot 9,
    // per Circle's stablecoin-evm storage layout; checked by reading it back).
    const slot = keccak256(
      encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [vault.address, 9n]),
    );
    await networkHelpers.setStorageAt(USDC, slot, pad(toHex(1000n * USD)));
    const pub = await viem.getPublicClient();
    const bal = (t: `0x${string}`) =>
      pub.readContract({
        address: t,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [vault.address],
      });
    assert.equal(await bal(USDC), 1000n * USD, 'USDC balance slot');

    const asAgent = await viem.getContractAt('AetherVault', vault.address, {
      client: { wallet: agent },
    });
    const deadline = BigInt(await networkHelpers.time.latest()) + 300n;
    await asAgent.write.swap([USDC, WETH, 500, 500n * USD, 0n, deadline]);
    const weth = await bal(WETH);
    assert.ok(weth > 0n, 'got WETH');
    assert.equal(await bal(USDC), 500n * USD);
    const exposure = await vault.read.exposureValue();
    // Bought at most 1% below Chainlink (plus the pool fee is inside that).
    assert.ok(exposure >= 495n * USD && exposure <= 505n * USD, `exposure ${String(exposure)}`);

    await asAgent.write.swap([WETH, USDC, 500, weth, 0n, deadline]);
    assert.equal(await bal(WETH), 0n);
    const back = await bal(USDC);
    assert.ok(back > 990n * USD, `round trip kept ${String(back)}`);
  });
});
