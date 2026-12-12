import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { aetherVaultBytecode } from '../src/index.js';

const { viem, networkHelpers } = await network.create();

const USD = 1_000_000n; // USDC has 6 decimals
const ETH = 10n ** 18n;
const HOUR = 3600;

async function setup(
  over: Partial<{
    agentMaySell: boolean;
    maxDailyVolume: bigint;
    maxDailyLossBps: number;
    sealUntil: bigint;
    feeBps: number;
  }> = {},
) {
  const [owner, agent, stranger, treasury] = await viem.getWalletClients();
  if (!owner || !agent || !stranger || !treasury) throw new Error('need 4 accounts');
  const usdc = await viem.deployContract('MockToken', ['USDC', 6]);
  const weth = await viem.deployContract('MockToken', ['WETH', 18]);
  const other = await viem.deployContract('MockToken', ['OTHER', 18]);
  const feed = await viem.deployContract('MockFeed', [8, 2000n * 10n ** 8n]); // $2000
  const router = await viem.deployContract('MockRouter');
  // Fair pool: 1 USDC unit -> 5e8 wei (ETH at $2000), and back.
  await router.write.setRate([usdc.address, weth.address, 5n * 10n ** 8n, 1n]);
  await router.write.setRate([weth.address, usdc.address, 2000n * USD, ETH]);
  await usdc.write.mint([router.address, 10n ** 15n]);
  await weth.write.mint([router.address, 10n ** 24n]);

  const vault = await viem.deployContract('AetherVault', [
    agent.account.address,
    router.address,
    usdc.address,
    {
      maxBuy: 1000n * USD,
      maxExposure: 1500n * USD,
      maxDailyVolume: over.maxDailyVolume ?? 5000n * USD,
      maxSlippageBps: 100,
      agentMaySell: over.agentMaySell ?? true,
      maxDailyLossBps: over.maxDailyLossBps ?? 0,
    },
    [weth.address],
    [feed.address],
    [HOUR],
    over.sealUntil ?? 0n,
    over.feeBps ? treasury.account.address : '0x0000000000000000000000000000000000000000',
    over.feeBps ?? 0,
  ]);
  await usdc.write.mint([vault.address, 10_000n * USD]);
  const asAgent = await viem.getContractAt('AetherVault', vault.address, {
    client: { wallet: agent },
  });
  const asStranger = await viem.getContractAt('AetherVault', vault.address, {
    client: { wallet: stranger },
  });
  const deadline = BigInt(await networkHelpers.time.latest()) + 300n;
  return {
    owner,
    agent,
    stranger,
    treasury,
    usdc,
    weth,
    other,
    feed,
    router,
    vault,
    asAgent,
    asStranger,
    deadline,
  };
}

describe('AetherVault', () => {
  it('lets the agent buy within the rules, paid to the vault, approval reset', async () => {
    const { usdc, weth, router, vault, asAgent, deadline } = await setup();
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, deadline]);
    assert.equal(await weth.read.balanceOf([vault.address]), ETH / 2n);
    assert.equal(await usdc.read.balanceOf([vault.address]), 9000n * USD);
    assert.equal((await router.read.lastRecipient()).toLowerCase(), vault.address.toLowerCase());
    assert.equal(await usdc.read.allowance([vault.address, router.address]), 0n);
    assert.equal(await vault.read.exposureValue(), 1000n * USD);
  });

  it('refuses anyone but the owner and the agent', async () => {
    const { usdc, weth, vault, asStranger, deadline } = await setup();
    await viem.assertions.revertWithCustomError(
      asStranger.write.swap([usdc.address, weth.address, 500, USD, 0n, deadline]),
      vault,
      'NotAllowed',
    );
  });

  it('caps a single agent buy', async () => {
    const { usdc, weth, vault, asAgent, deadline } = await setup();
    await viem.assertions.revertWithCustomErrorWithArgs(
      asAgent.write.swap([usdc.address, weth.address, 500, 1001n * USD, 0n, deadline]),
      vault,
      'BuyTooLarge',
      [1001n * USD, 1000n * USD],
    );
  });

  it('enforces the oracle floor whatever minOut the agent passes', async () => {
    const { usdc, weth, router, asAgent, deadline } = await setup();
    // Pool 2% worse than Chainlink: beyond the 1% limit, so the router sees a higher minimum.
    await router.write.setRate([usdc.address, weth.address, 49n * 10n ** 7n, 1n]);
    await viem.assertions.revertWith(
      asAgent.write.swap([usdc.address, weth.address, 500, 100n * USD, 0n, deadline]),
      'Too little received',
    );
    // 0.5% worse: inside the limit, fills.
    await router.write.setRate([usdc.address, weth.address, 4975n * 10n ** 5n, 1n]);
    await asAgent.write.swap([usdc.address, weth.address, 500, 100n * USD, 0n, deadline]);
  });

  it('only trades the quote token against listed tokens', async () => {
    const { usdc, weth, other, vault, asAgent, deadline } = await setup();
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([weth.address, other.address, 500, ETH, 0n, deadline]),
      vault,
      'NotQuotePair',
    );
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, usdc.address, 500, USD, 0n, deadline]),
      vault,
      'NotQuotePair',
    );
    await viem.assertions.revertWithCustomErrorWithArgs(
      asAgent.write.swap([usdc.address, other.address, 500, USD, 0n, deadline]),
      vault,
      'MarketNotAllowed',
      [other.address],
    );
  });

  it('stops agent buys past the exposure cap', async () => {
    const { usdc, weth, vault, asAgent, deadline } = await setup();
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, deadline]);
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, weth.address, 500, 600n * USD, 0n, deadline]),
      vault,
      'ExposureTooHigh',
    );
  });

  it('caps daily agent volume and resets the next day', async () => {
    const { usdc, weth, vault, asAgent } = await setup({ maxDailyVolume: 1500n * USD });
    const dl = async () => BigInt(await networkHelpers.time.latest()) + 300n;
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, await dl()]);
    await asAgent.write.swap([weth.address, usdc.address, 500, ETH / 4n, 0n, await dl()]); // $500
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([weth.address, usdc.address, 500, ETH / 8n, 0n, await dl()]),
      vault,
      'DailyVolumeExceeded',
    );
    await networkHelpers.time.increase(24 * HOUR);
    // The feed must be fresh again after the jump.
    const { feed } = {
      feed: await viem.getContractAt('MockFeed', (await vault.read.markets([weth.address]))[0]),
    };
    await feed.write.set([2000n * 10n ** 8n, BigInt(await networkHelpers.time.latest())]);
    await asAgent.write.swap([weth.address, usdc.address, 500, ETH / 8n, 0n, await dl()]);
  });

  it('refuses stale or broken prices', async () => {
    const { usdc, weth, feed, vault, asAgent } = await setup();
    await networkHelpers.time.increase(HOUR + 1);
    const dl = BigInt(await networkHelpers.time.latest()) + 300n;
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, weth.address, 500, USD, 0n, dl]),
      vault,
      'StalePrice',
    );
    await feed.write.set([0n, BigInt(await networkHelpers.time.latest())]);
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, weth.address, 500, USD, 0n, dl]),
      vault,
      'BadPrice',
    );
  });

  it('refuses an expired swap', async () => {
    const { usdc, weth, vault, asAgent } = await setup();
    const past = BigInt(await networkHelpers.time.latest()) - 1n;
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, weth.address, 500, USD, 0n, past]),
      vault,
      'Expired',
    );
  });

  it('keeps agent sells off when the rules say so, but the owner can sell', async () => {
    const { usdc, weth, vault, asAgent, deadline } = await setup({ agentMaySell: false });
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, deadline]);
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([weth.address, usdc.address, 500, ETH / 4n, 0n, deadline]),
      vault,
      'AgentMayNotSell',
    );
    await vault.write.swap([weth.address, usdc.address, 500, ETH / 2n, 0n, deadline]);
    assert.equal(await weth.read.balanceOf([vault.address]), 0n);
  });

  it('never lets the agent withdraw; the owner always can', async () => {
    const { owner, agent, usdc, vault, asAgent } = await setup();
    await viem.assertions.revertWithCustomError(
      asAgent.write.withdraw([usdc.address, USD, agent.account.address]),
      vault,
      'OwnableUnauthorizedAccount',
    );
    await vault.write.pause();
    await vault.write.withdraw([usdc.address, 10_000n * USD, owner.account.address]);
    assert.equal(await usdc.read.balanceOf([vault.address]), 0n);
  });

  it('lets the agent pause but only the owner resume', async () => {
    const { usdc, weth, vault, asAgent, deadline } = await setup();
    await asAgent.write.pause();
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, weth.address, 500, USD, 0n, deadline]),
      vault,
      'EnforcedPause',
    );
    await viem.assertions.revertWithCustomError(
      asAgent.write.unpause(),
      vault,
      'OwnableUnauthorizedAccount',
    );
    await vault.write.unpause();
    await asAgent.write.swap([usdc.address, weth.address, 500, USD, 0n, deadline]);
  });

  it('only the owner changes the agent, rules and markets; slippage is capped', async () => {
    const { stranger, other, feed, vault, asAgent } = await setup();
    await viem.assertions.revertWithCustomError(
      asAgent.write.setAgent([stranger.account.address]),
      vault,
      'OwnableUnauthorizedAccount',
    );
    await viem.assertions.revertWithCustomError(
      vault.write.setLimits([
        {
          maxBuy: 1n,
          maxExposure: 1n,
          maxDailyVolume: 1n,
          maxSlippageBps: 1001,
          agentMaySell: true,
          maxDailyLossBps: 0,
        },
      ]),
      vault,
      'BadLimits',
    );
    await vault.write.setMarket([other.address, feed.address, HOUR, true]);
    assert.equal(await vault.read.listedCount(), 2n);
    await vault.write.setAgent([stranger.account.address]);
    assert.equal((await vault.read.agent()).toLowerCase(), stranger.account.address.toLowerCase());
  });

  it('halts agent buys after the daily loss limit, still allows sells, resets next day', async () => {
    const { usdc, weth, feed, vault, asAgent } = await setup({ maxDailyLossBps: 500 });
    const dl = async () => BigInt(await networkHelpers.time.latest()) + 300n;
    // First agent swap of the day sets the baseline: $10,000.
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, await dl()]);
    assert.equal(await vault.read.dayStartValue(), 10_000n * USD);
    // ETH halves: 0.5 ETH is now worth $500, the vault $9,500 (exactly -5%: still allowed).
    await feed.write.set([1000n * 10n ** 8n, BigInt(await networkHelpers.time.latest())]);
    assert.equal(await vault.read.vaultValue(), 9_500n * USD);
    // ETH falls more: the vault is under $9,500, so buys stop.
    await feed.write.set([900n * 10n ** 8n, BigInt(await networkHelpers.time.latest())]);
    await viem.assertions.revertWithCustomError(
      asAgent.write.swap([usdc.address, weth.address, 500, 10n * USD, 0n, await dl()]),
      vault,
      'DailyLossLimit',
    );
    // Selling to cut risk still works (the mock pool still pays the old rate, above the floor).
    await asAgent.write.swap([weth.address, usdc.address, 500, ETH / 4n, 0n, await dl()]);
    // Next UTC day: a new baseline, buying allowed again.
    await networkHelpers.time.increase(24 * HOUR);
    await feed.write.set([2000n * 10n ** 8n, BigInt(await networkHelpers.time.latest())]);
    await asAgent.write.swap([usdc.address, weth.address, 500, 10n * USD, 0n, await dl()]);
  });

  it('does not count a withdrawal as a loss', async () => {
    const { owner, usdc, weth, vault, asAgent } = await setup({ maxDailyLossBps: 500 });
    const dl = async () => BigInt(await networkHelpers.time.latest()) + 300n;
    await asAgent.write.swap([usdc.address, weth.address, 500, 100n * USD, 0n, await dl()]);
    await vault.write.withdraw([usdc.address, 5_000n * USD, owner.account.address]);
    assert.equal(await vault.read.dayStartValue(), 5_000n * USD);
    await asAgent.write.swap([usdc.address, weth.address, 500, 100n * USD, 0n, await dl()]);
  });

  it('a sealed vault only gets stricter until the seal ends', async () => {
    const now = BigInt(await networkHelpers.time.latest());
    const { other, feed, weth, vault } = await setup({ sealUntil: now + 7n * 24n * 3600n });
    assert.equal(await vault.read.isSealed(), true);
    const base = {
      maxBuy: 1000n * USD,
      maxExposure: 1500n * USD,
      maxDailyVolume: 5000n * USD,
      maxSlippageBps: 100,
      agentMaySell: true,
      maxDailyLossBps: 0,
    };
    // Looser: refused.
    await viem.assertions.revertWithCustomError(
      vault.write.setLimits([{ ...base, maxBuy: 2000n * USD }]),
      vault,
      'SealedRules',
    );
    // Stricter (lower cap, a loss limit switched on): allowed.
    await vault.write.setLimits([{ ...base, maxBuy: 500n * USD, maxDailyLossBps: 300 }]);
    // Turning the loss limit back off would loosen it.
    await viem.assertions.revertWithCustomError(
      vault.write.setLimits([{ ...base, maxBuy: 500n * USD }]),
      vault,
      'SealedRules',
    );
    // New markets refused; switching one off allowed, back on refused.
    await viem.assertions.revertWithCustomError(
      vault.write.setMarket([other.address, feed.address, HOUR, true]),
      vault,
      'SealedRules',
    );
    await vault.write.setMarket([weth.address, feed.address, HOUR, false]);
    await viem.assertions.revertWithCustomError(
      vault.write.setMarket([weth.address, feed.address, HOUR, true]),
      vault,
      'SealedRules',
    );
    // A seal can be extended, never shortened.
    await viem.assertions.revertWithCustomError(vault.write.seal([now + 3600n]), vault, 'BadSeal');
    // After it ends, the owner can loosen again.
    await networkHelpers.time.increase(8 * 24 * HOUR);
    assert.equal(await vault.read.isSealed(), false);
    await vault.write.setLimits([{ ...base, maxBuy: 2000n * USD }]);
    await vault.write.setMarket([weth.address, feed.address, HOUR, true]);
  });

  it('pays the swap fee on agent swaps only, capped at 0.30%', async () => {
    const { treasury, usdc, weth, vault, asAgent, deadline } = await setup({ feeBps: 10 });
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, deadline]);
    assert.equal(await usdc.read.balanceOf([treasury.account.address]), USD); // 0.10% of $1,000
    assert.equal(await usdc.read.balanceOf([vault.address]), 8_999n * USD);
    await asAgent.write.swap([weth.address, usdc.address, 500, ETH / 2n, 0n, deadline]);
    assert.equal(await usdc.read.balanceOf([treasury.account.address]), 2n * USD);
    // The owner's own swaps pay nothing.
    await vault.write.swap([usdc.address, weth.address, 500, 100n * USD, 0n, deadline]);
    assert.equal(await usdc.read.balanceOf([treasury.account.address]), 2n * USD);
    await assert.rejects(setup({ feeBps: 31 }));
  });

  it('lets a buy spend all the cash even though the fee comes on top', async () => {
    const { owner, treasury, usdc, weth, vault, asAgent, deadline } = await setup({ feeBps: 10 });
    await vault.write.withdraw([usdc.address, 9_000n * USD, owner.account.address]);
    await asAgent.write.swap([usdc.address, weth.address, 500, 1000n * USD, 0n, deadline]);
    assert.equal(await usdc.read.balanceOf([vault.address]), 0n);
    assert.equal(await usdc.read.balanceOf([treasury.account.address]), 0n);
    assert.equal(await weth.read.balanceOf([vault.address]), ETH / 2n);
  });

  it('ships the bytecode that was compiled', () => {
    const art = JSON.parse(
      readFileSync(
        new URL('../artifacts/contracts/AetherVault.sol/AetherVault.json', import.meta.url),
        'utf8',
      ),
    ) as { bytecode: string };
    assert.equal(
      aetherVaultBytecode,
      art.bytecode,
      'run `pnpm --filter @aetherpay/contracts generate`',
    );
  });
});
