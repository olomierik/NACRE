import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPayoutTree, endpointHash, EPOCH_ROOT_TYPES, settlementDomain } from '@aetherpay/core';
import { network } from 'hardhat';
import { encodeFunctionData, getAddress, keccak256, stringToHex, type Hex } from 'viem';

const { viem, networkHelpers } = await network.create();

const USD = 1_000_000n; // USDC has 6 decimals
const HOUR = 3600;
const DAY = 86_400;
const ZERO = '0x0000000000000000000000000000000000000000';

const TERMS = {
  endpointHash: endpointHash('GET', 'https://api.weather.test/v1/forecast'),
  uptimeTargetBps: 9990,
  p95LatencyMs: 800,
  maxErrorRateBps: 100,
  maxSchemaFailBps: 100,
  payoutMultiple: 10,
  epochLength: HOUR,
  epochCap: 5000n * USD,
  minBond: 10_000n * USD,
};

async function setup() {
  const wallets = await viem.getWalletClients();
  const [
    owner,
    guardian,
    provider,
    signer,
    arbitrator,
    treasury,
    buyerA,
    buyerB,
    relayer,
    ...rest
  ] = wallets;
  if (
    !owner ||
    !guardian ||
    !provider ||
    !signer ||
    !arbitrator ||
    !treasury ||
    !buyerA ||
    !buyerB ||
    !relayer
  )
    throw new Error('need more accounts');
  const mons = rest.slice(0, 3);
  if (mons.length < 3) throw new Error('need 3 monitor accounts');
  const publicClient = await viem.getPublicClient();
  const usdc = await viem.deployContract('MockToken', ['USDC', 6]);

  const impl = {
    reg: await viem.deployContract('GuaranteeRegistry'),
    vault: await viem.deployContract('BondVault'),
    mon: await viem.deployContract('MonitorStaking'),
    set: await viem.deployContract('Settlement'),
    court: await viem.deployContract('DisputeCourt'),
  };
  const deployProxy = async (implementation: Hex, init: Hex) =>
    (await viem.deployContract('BondedProxy', [implementation, init])).address;
  const o = owner.account.address;
  const g = guardian.account.address;
  const t = treasury.account.address;
  const regAddr = await deployProxy(
    impl.reg.address,
    encodeFunctionData({ abi: impl.reg.abi, functionName: 'initialize', args: [o, g] }),
  );
  const vaultAddr = await deployProxy(
    impl.vault.address,
    encodeFunctionData({
      abi: impl.vault.abi,
      functionName: 'initialize',
      args: [o, g, usdc.address, regAddr, t],
    }),
  );
  const monAddr = await deployProxy(
    impl.mon.address,
    encodeFunctionData({
      abi: impl.mon.abi,
      functionName: 'initialize',
      args: [o, g, usdc.address, t],
    }),
  );
  const setAddr = await deployProxy(
    impl.set.address,
    encodeFunctionData({
      abi: impl.set.abi,
      functionName: 'initialize',
      args: [o, g, usdc.address, regAddr, vaultAddr, monAddr, t],
    }),
  );
  const courtAddr = await deployProxy(
    impl.court.address,
    encodeFunctionData({
      abi: impl.court.abi,
      functionName: 'initialize',
      args: [o, g, usdc.address, regAddr, setAddr, monAddr, arbitrator.account.address, t],
    }),
  );

  const reg = await viem.getContractAt('GuaranteeRegistry', regAddr);
  const vault = await viem.getContractAt('BondVault', vaultAddr);
  const mon = await viem.getContractAt('MonitorStaking', monAddr);
  const settlement = await viem.getContractAt('Settlement', setAddr);
  const court = await viem.getContractAt('DisputeCourt', courtAddr);
  await reg.write.setBondVault([vaultAddr]);
  await vault.write.setSettlement([setAddr]);
  await settlement.write.setCourt([courtAddr]);
  await mon.write.setSlasher([courtAddr]);
  for (const m of mons) await mon.write.addMonitor([m.account.address]);

  // The provider registers its promise and bonds $10,000.
  const as = { client: { wallet: provider } };
  const regP = await viem.getContractAt('GuaranteeRegistry', regAddr, as);
  const vaultP = await viem.getContractAt('BondVault', vaultAddr, as);
  const courtP = await viem.getContractAt('DisputeCourt', courtAddr, as);
  await regP.write.register([TERMS, signer.account.address]);
  const id = 1n;
  await usdc.write.mint([provider.account.address, 100_000n * USD]);
  const usdcP = await viem.getContractAt('MockToken', usdc.address, as);
  await usdcP.write.approve([vaultAddr, 2n ** 255n]);
  await usdcP.write.approve([courtAddr, 2n ** 255n]);
  await vaultP.write.deposit([id, 10_000n * USD]);

  const chainId = await publicClient.getChainId();
  /** Monitors sign an epoch root (sorted by address, as Settlement requires). */
  const signRoot = async (
    epoch: bigint,
    root: Hex,
    total: bigint,
    covered: bigint,
    signers = mons,
  ) => {
    const sorted = [...signers].sort((a, b) =>
      BigInt(a.account.address) < BigInt(b.account.address) ? -1 : 1,
    );
    return Promise.all(
      sorted.map((m) =>
        m.signTypedData({
          domain: settlementDomain(chainId, setAddr),
          types: EPOCH_ROOT_TYPES,
          primaryType: 'EpochRoot',
          message: { guaranteeId: id, epoch, root, total, coveredVolume: covered },
        }),
      ),
    );
  };
  const nowEpoch = async () => BigInt(await networkHelpers.time.latest()) / BigInt(HOUR);
  return {
    owner,
    guardian,
    provider,
    arbitrator,
    treasury,
    buyerA,
    buyerB,
    relayer,
    mons,
    usdc,
    reg,
    regP,
    vault,
    vaultP,
    mon,
    settlement,
    court,
    courtP,
    id,
    signRoot,
    nowEpoch,
  };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

/** Submits a root for the epoch that just ended. */
async function submitted(c: Ctx, payouts: Map<string, bigint>, covered = 300n * USD) {
  const epoch = (await c.nowEpoch()) - 1n;
  const tree = buildPayoutTree(c.id, Number(epoch), payouts);
  const sigs = await c.signRoot(epoch, tree.root, tree.total, covered);
  await c.settlement.write.submitEpochRoot([c.id, epoch, tree.root, tree.total, covered, sigs]);
  return { epoch, tree };
}

function entryFor(tree: ReturnType<typeof buildPayoutTree>, buyer: string) {
  const e = tree.entries.find((x) => x.buyer.toLowerCase() === buyer.toLowerCase());
  if (!e) throw new Error('no entry');
  return e;
}

describe('GuaranteeRegistry', () => {
  it('registers terms and locks changes until the next epoch', async () => {
    const c = await setup();
    assert.equal(await c.reg.read.providerOf([c.id]), getAddress(c.provider.account.address));
    assert.equal((await c.reg.read.getTerms([c.id])).uptimeTargetBps, 9990);
    await c.regP.write.updateTerms([c.id, { ...TERMS, uptimeTargetBps: 9000 }]);
    // Weakened terms are pending, not in force.
    assert.equal((await c.reg.read.getTerms([c.id])).uptimeTargetBps, 9990);
    const now = await c.nowEpoch();
    assert.equal((await c.reg.read.termsAt([c.id, now + 1n])).uptimeTargetBps, 9000);
    await networkHelpers.time.increase(HOUR);
    assert.equal((await c.reg.read.getTerms([c.id])).uptimeTargetBps, 9000);
    // The old epoch still settles on the old terms.
    assert.equal((await c.reg.read.termsAt([c.id, now])).uptimeTargetBps, 9990);
    await viem.assertions.revertWithCustomErrorWithArgs(
      c.regP.write.updateTerms([c.id, { ...TERMS, epochLength: 2 * HOUR }]),
      c.reg,
      'BadTerms',
      ['epoch length is fixed'],
    );
    await viem.assertions.revertWithCustomError(
      c.reg.write.updateTerms([c.id, TERMS]),
      c.reg,
      'NotProvider',
    );
  });

  it('flags an under-bonded guarantee and checks maintenance notice', async () => {
    const c = await setup();
    assert.equal(await c.reg.read.underBonded([c.id]), false);
    await c.regP.write.updateTerms([c.id, { ...TERMS, minBond: 20_000n * USD }]);
    await networkHelpers.time.increase(HOUR);
    assert.equal(await c.reg.read.underBonded([c.id]), true);
    const now = BigInt(await networkHelpers.time.latest());
    await viem.assertions.revertWithCustomErrorWithArgs(
      c.regP.write.announceMaintenance([c.id, now + 3600n, now + 7200n]),
      c.reg,
      'BadWindow',
      ['less than 24 hours notice'],
    );
    const period = BigInt(30 * DAY);
    const start = (now / period + 1n) * period + BigInt(DAY);
    await c.regP.write.announceMaintenance([c.id, start, start + 3n * 3600n]);
    await viem.assertions.revertWithCustomErrorWithArgs(
      c.regP.write.announceMaintenance([c.id, start + 4n * 3600n, start + 6n * 3600n]),
      c.reg,
      'BadWindow',
      ['over 4 hours this period'],
    );
    assert.equal(await c.reg.read.maintenanceCount([c.id]), 1n);
  });

  it('upgrades only through the owner', async () => {
    const c = await setup();
    const v2 = await viem.deployContract('GuaranteeRegistryV2');
    await viem.assertions.revertWithCustomError(
      c.regP.write.upgradeToAndCall([v2.address, '0x']),
      c.reg,
      'OwnableUnauthorizedAccount',
    );
    await c.reg.write.upgradeToAndCall([v2.address, '0x']);
    const up = await viem.getContractAt('GuaranteeRegistryV2', c.reg.address);
    assert.equal(await up.read.version(), 2n);
    assert.equal((await up.read.getTerms([c.id])).payoutMultiple, 10);
  });
});

describe('Settlement', () => {
  it('pays buyers through Merkle claims after the challenge window', async () => {
    const c = await setup();
    await networkHelpers.time.increase(HOUR);
    const payouts = new Map([
      [c.buyerA.account.address, 1000n * USD],
      [c.buyerB.account.address, 1000n * USD],
    ]);
    const { epoch, tree } = await submitted(c, payouts);
    assert.equal(await c.settlement.read.openClaims([c.id]), 1n);
    await viem.assertions.revertWithCustomError(
      c.settlement.write.finalize([c.id, epoch]),
      c.settlement,
      'WindowOpen',
    );
    await networkHelpers.time.increase(DAY);
    await c.settlement.write.finalize([c.id, epoch]);
    assert.equal(await c.vault.read.bondOf([c.id]), 8000n * USD);

    // A relayer claims for buyer A; the USDC goes to buyer A.
    const a = entryFor(tree, c.buyerA.account.address);
    const asRelayer = await viem.getContractAt('Settlement', c.settlement.address, {
      client: { wallet: c.relayer },
    });
    await asRelayer.write.claim([c.id, epoch, c.buyerA.account.address, a.amount, a.proof]);
    assert.equal(await c.usdc.read.balanceOf([c.buyerA.account.address]), 1000n * USD);
    await viem.assertions.revertWithCustomError(
      asRelayer.write.claim([c.id, epoch, c.buyerA.account.address, a.amount, a.proof]),
      c.settlement,
      'AlreadyClaimed',
    );
    // A forged amount fails the proof.
    const b = entryFor(tree, c.buyerB.account.address);
    await viem.assertions.revertWithCustomError(
      asRelayer.write.claim([c.id, epoch, c.buyerB.account.address, b.amount - 1n, b.proof]),
      c.settlement,
      'BadProof',
    );
    // Unclaimed payouts return to the bond after 90 days.
    await networkHelpers.time.increase(91 * DAY);
    await c.settlement.write.sweepExpired([c.id, epoch]);
    assert.equal(await c.vault.read.bondOf([c.id]), 9000n * USD);
  });

  it('needs two thirds of the monitors, the cap and a finished epoch', async () => {
    const c = await setup();
    await networkHelpers.time.increase(HOUR);
    const epoch = (await c.nowEpoch()) - 1n;
    const tree = buildPayoutTree(
      c.id,
      Number(epoch),
      new Map([[c.buyerA.account.address, 1000n * USD]]),
    );
    const one = await c.signRoot(epoch, tree.root, tree.total, 0n, c.mons.slice(0, 1));
    await viem.assertions.revertWithCustomError(
      c.settlement.write.submitEpochRoot([c.id, epoch, tree.root, tree.total, 0n, one]),
      c.settlement,
      'NotEnoughSignatures',
    );
    const two = await c.signRoot(epoch, tree.root, tree.total, 0n, c.mons.slice(0, 2));
    const first = two[0] as Hex;
    await viem.assertions.revertWithCustomError(
      c.settlement.write.submitEpochRoot([c.id, epoch, tree.root, tree.total, 0n, [first, first]]),
      c.settlement,
      'BadSignatureOrder',
    );
    const big = 6000n * USD;
    const sigsBig = await c.signRoot(epoch, tree.root, big, 0n);
    await viem.assertions.revertWithCustomError(
      c.settlement.write.submitEpochRoot([c.id, epoch, tree.root, big, 0n, sigsBig]),
      c.settlement,
      'OverCap',
    );
    const current = await c.nowEpoch();
    const sigsNow = await c.signRoot(current, tree.root, tree.total, 0n);
    await viem.assertions.revertWithCustomError(
      c.settlement.write.submitEpochRoot([c.id, current, tree.root, tree.total, 0n, sigsNow]),
      c.settlement,
      'EpochNotOver',
    );
    await c.settlement.write.submitEpochRoot([c.id, epoch, tree.root, tree.total, 0n, two]);
  });

  it('refuses a leaf above 20% of the cap', async () => {
    const c = await setup();
    await networkHelpers.time.increase(HOUR);
    const { epoch, tree } = await submitted(c, new Map([[c.buyerA.account.address, 1001n * USD]]));
    await networkHelpers.time.increase(DAY);
    await c.settlement.write.finalize([c.id, epoch]);
    const a = entryFor(tree, c.buyerA.account.address);
    await viem.assertions.revertWithCustomError(
      c.settlement.write.claim([c.id, epoch, c.buyerA.account.address, a.amount, a.proof]),
      c.settlement,
      'OverBuyerShare',
    );
  });

  it('charges the protocol fee on covered volume and pays pro rata from a thin bond', async () => {
    const c = await setup();
    await c.settlement.write.setProtocolFeeBps([75]);
    await viem.assertions.revertWithCustomError(
      c.settlement.write.setProtocolFeeBps([201]),
      c.settlement,
      'FeeTooHigh',
    );
    // Shrink the bond to $1,500 (after the 14-day delay).
    await c.vaultP.write.requestWithdraw([c.id, 8500n * USD]);
    await networkHelpers.time.increase(14 * DAY);
    await c.vaultP.write.withdraw([c.id]);
    await networkHelpers.time.increase(HOUR);
    const { epoch, tree } = await submitted(
      c,
      new Map([
        [c.buyerA.account.address, 1000n * USD],
        [c.buyerB.account.address, 1000n * USD],
      ]),
      20_000n * USD,
    );
    await networkHelpers.time.increase(DAY);
    await c.settlement.write.finalize([c.id, epoch]);
    // $1,500 funded of $2,000 owed: every claim is paid 75%. Nothing is left for the fee.
    const a = entryFor(tree, c.buyerA.account.address);
    await c.settlement.write.claim([c.id, epoch, c.buyerA.account.address, a.amount, a.proof]);
    assert.equal(await c.usdc.read.balanceOf([c.buyerA.account.address]), 750n * USD);
    assert.equal(await c.vault.read.bondOf([c.id]), 0n);
  });

  it('takes the protocol fee from the bond at finalization', async () => {
    const c = await setup();
    await c.settlement.write.setProtocolFeeBps([75]);
    await networkHelpers.time.increase(HOUR);
    const { epoch } = await submitted(
      c,
      new Map([[c.buyerA.account.address, 100n * USD]]),
      20_000n * USD,
    );
    await networkHelpers.time.increase(DAY);
    await c.settlement.write.finalize([c.id, epoch]);
    // 0.75% of $20,000 covered volume = $150.
    assert.equal(await c.usdc.read.balanceOf([c.treasury.account.address]), 150n * USD);
    assert.equal(await c.vault.read.bondOf([c.id]), (10_000n - 100n - 150n) * USD);
  });
});

describe('BondVault', () => {
  it('delays withdrawals 14 days and freezes them while claims are open', async () => {
    const c = await setup();
    await c.vaultP.write.requestWithdraw([c.id, 1000n * USD]);
    await viem.assertions.revertWithCustomError(
      c.vaultP.write.withdraw([c.id]),
      c.vault,
      'NotReady',
    );
    await networkHelpers.time.increase(14 * DAY);
    await submitted(c, new Map([[c.buyerA.account.address, 100n * USD]]));
    await viem.assertions.revertWithCustomError(
      c.vaultP.write.withdraw([c.id]),
      c.vault,
      'ClaimsOpen',
    );
    await viem.assertions.revertWithCustomError(
      c.vault.write.slash([c.id, 1n, c.owner.account.address]),
      c.vault,
      'NotSettlement',
    );
  });

  it('caps total value locked and charges the yearly bond fee', async () => {
    const c = await setup();
    await c.vault.write.setTvlCap([12_000n * USD]);
    await viem.assertions.revertWithCustomError(
      c.vaultP.write.deposit([c.id, 5000n * USD]),
      c.vault,
      'OverTvlCap',
    );
    await c.vault.write.setBondFeeBps([200]);
    await viem.assertions.revertWithCustomError(
      c.vault.write.setBondFeeBps([501]),
      c.vault,
      'FeeTooHigh',
    );
    await c.vault.write.chargeFee([c.id]);
    await networkHelpers.time.increase(365 * DAY);
    await c.vault.write.chargeFee([c.id]);
    const fee = await c.usdc.read.balanceOf([c.treasury.account.address]);
    assert.ok(fee >= 199n * USD && fee <= 201n * USD, `fee ${String(fee)}`);
  });

  it('stops money movement when the guardian pauses', async () => {
    const c = await setup();
    const asGuardian = await viem.getContractAt('BondVault', c.vault.address, {
      client: { wallet: c.guardian },
    });
    await asGuardian.write.pause();
    await viem.assertions.revertWithCustomError(
      c.vaultP.write.deposit([c.id, USD]),
      c.vault,
      'EnforcedPause',
    );
    const asStranger = await viem.getContractAt('BondVault', c.vault.address, {
      client: { wallet: c.buyerA },
    });
    await viem.assertions.revertWithCustomError(asStranger.write.pause(), c.vault, 'NotGuardian');
  });
});

describe('DisputeCourt', () => {
  it('holds payouts during a dispute; upheld voids the epoch and refunds the fee', async () => {
    const c = await setup();
    await networkHelpers.time.increase(HOUR);
    const { epoch } = await submitted(c, new Map([[c.buyerA.account.address, 500n * USD]]));
    const before = await c.usdc.read.balanceOf([c.provider.account.address]);
    await c.courtP.write.raise([c.id, epoch, keccak256(stringToHex('provider logs'))]);
    assert.equal(await c.settlement.read.stateOf([c.id, epoch]), 2); // Disputed
    await networkHelpers.time.increase(DAY);
    await viem.assertions.revertWithCustomError(
      c.settlement.write.finalize([c.id, epoch]),
      c.settlement,
      'WrongState',
    );
    const asArb = await viem.getContractAt('DisputeCourt', c.court.address, {
      client: { wallet: c.arbitrator },
    });
    await asArb.write.resolve([1n, true]);
    assert.equal(await c.settlement.read.stateOf([c.id, epoch]), 4); // Voided
    assert.equal(await c.usdc.read.balanceOf([c.provider.account.address]), before);
    assert.equal(await c.settlement.read.openClaims([c.id]), 0n);
    assert.equal(await c.vault.read.bondOf([c.id]), 10_000n * USD);
  });

  it('rejected: the provider pays the fee and payouts go ahead', async () => {
    const c = await setup();
    await networkHelpers.time.increase(HOUR);
    const { epoch } = await submitted(c, new Map([[c.buyerA.account.address, 500n * USD]]));
    await c.courtP.write.raise([c.id, epoch, keccak256(stringToHex('weak evidence'))]);
    const asArb = await viem.getContractAt('DisputeCourt', c.court.address, {
      client: { wallet: c.arbitrator },
    });
    await asArb.write.resolve([1n, false]);
    assert.equal(await c.usdc.read.balanceOf([c.treasury.account.address]), 25n * USD);
    await c.settlement.write.finalize([c.id, epoch]);
    assert.equal(await c.vault.read.bondOf([c.id]), 9500n * USD);
    await viem.assertions.revertWithCustomError(
      asArb.write.penalizeMonitors([1n, [c.mons[0]?.account.address ?? ZERO], USD]),
      c.court,
      'NotUpheld',
    );
  });

  it('only the provider disputes, only inside the window; a missed deadline lets results stand', async () => {
    const c = await setup();
    await networkHelpers.time.increase(HOUR);
    const { epoch } = await submitted(c, new Map([[c.buyerA.account.address, 500n * USD]]));
    await viem.assertions.revertWithCustomError(
      c.court.write.raise([c.id, epoch, keccak256('0x01')]),
      c.court,
      'NotProvider',
    );
    await c.courtP.write.raise([c.id, epoch, keccak256('0x01')]);
    await networkHelpers.time.increase(73 * HOUR);
    await c.court.write.expire([1n]);
    await c.settlement.write.finalize([c.id, epoch]);
    assert.equal(await c.settlement.read.stateOf([c.id, epoch]), 3); // Finalized

    await networkHelpers.time.increase(HOUR);
    const late = await submitted(c, new Map([[c.buyerA.account.address, 100n * USD]]));
    await networkHelpers.time.increase(DAY);
    await viem.assertions.revertWithCustomError(
      c.courtP.write.raise([c.id, late.epoch, keccak256('0x02')]),
      c.settlement,
      'WindowClosed',
    );
  });
});

describe('MonitorStaking', () => {
  it('stakes with an unstaking delay and opens the set in version 2', async () => {
    const c = await setup();
    const m = c.buyerB;
    await c.usdc.write.mint([m.account.address, 1000n * USD]);
    const usdcM = await viem.getContractAt('MockToken', c.usdc.address, { client: { wallet: m } });
    await usdcM.write.approve([c.mon.address, 2n ** 255n]);
    const monM = await viem.getContractAt('MonitorStaking', c.mon.address, {
      client: { wallet: m },
    });
    await monM.write.stake([500n * USD]);
    await viem.assertions.revertWithCustomError(monM.write.join(), c.mon, 'NotAllowed');
    await c.mon.write.setOpenSet([true, 500n * USD]);
    await monM.write.join();
    assert.equal(await c.mon.read.activeCount(), 4n);
    await monM.write.unstake([100n * USD]);
    assert.equal(await c.mon.read.isActive([m.account.address]), false);
    await viem.assertions.revertWithCustomError(monM.write.withdrawStake(), c.mon, 'NotReady');
    // Slashing takes the remaining stake first ($400), then $50 of what is unstaking.
    await c.mon.write.slashMonitor([m.account.address, 450n * USD]);
    await networkHelpers.time.increase(7 * DAY);
    await monM.write.withdrawStake();
    assert.equal(await c.usdc.read.balanceOf([m.account.address]), 550n * USD);
  });
});
