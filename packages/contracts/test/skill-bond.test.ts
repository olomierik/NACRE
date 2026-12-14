import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import {
  encodeFunctionData,
  getAddress,
  keccak256,
  parseEther,
  stringToHex,
  zeroHash,
  type Address,
  type ContractErrorName,
  type Hex,
} from 'viem';

/**
 * With BASE_FORK_URL set, the same tests run on a local copy of Base with the real USDC and PIX.
 * Nothing is ever sent to Base itself.
 */
const FORK = process.env.BASE_FORK_URL;
const USDC: Address = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PIX: Address = '0xc5A08e7f33debFb1017ea15669E2A0FB944CccCc';
/** Uniswap v4's PoolManager: it holds both tokens, so the copy can hand some out. */
const POOL_MANAGER: Address = '0x498581fF718922c3f8e6A244956aF099B2652b2b';

const { viem, networkHelpers } = await network.create(FORK ? 'baseFork' : undefined);

const USD = 1_000_000n;
const PIX_UNIT = parseEther('1');
const DAY = 86_400;
const SKILL = keccak256(stringToHex('skill-1'));
const FAILED = 1;
const ACTIVE = 0;
const UNBONDING = 1;
const SETTINGS = {
  cooldown: 7n * BigInt(DAY),
  disputeWindow: 3n * BigInt(DAY),
  defaultMinBond: 20n * USD,
  maxSlashUsdc: 5n * USD,
  maxSlashPix: 100n * PIX_UNIT,
};
const TYPES = {
  Attestation: [
    { name: 'runId', type: 'bytes32' },
    { name: 'skillId', type: 'bytes32' },
    { name: 'seller', type: 'address' },
    { name: 'buyer', type: 'address' },
    { name: 'outcome', type: 'uint8' },
    { name: 'usdcAmount', type: 'uint256' },
    { name: 'pixAmount', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

const runId = (n: number | string) => keccak256(stringToHex(`run-${String(n)}`));

async function tokens() {
  if (!FORK) {
    const usdc = await viem.deployContract('MockToken', ['USDC', 6]);
    const pix = await viem.deployContract('MockToken', ['PIX', 18]);
    return {
      usdc,
      pix,
      give: async (to: Address, usd: bigint, p: bigint) => {
        await usdc.write.mint([to, usd]);
        await pix.write.mint([to, p]);
      },
    };
  }
  const usdc = await viem.getContractAt('MockToken', USDC);
  const pix = await viem.getContractAt('MockToken', PIX);
  return {
    usdc,
    pix,
    give: async (to: Address, usd: bigint, p: bigint) => {
      await networkHelpers.impersonateAccount(POOL_MANAGER);
      await networkHelpers.setBalance(POOL_MANAGER, parseEther('1'));
      const as = { account: POOL_MANAGER };
      await usdc.write.transfer([to, usd], as);
      await pix.write.transfer([to, p], as);
    },
  };
}

async function setup() {
  const [owner, arbiter, attestor, seller, buyer, stranger] = await viem.getWalletClients();
  if (!owner || !arbiter || !attestor || !seller || !buyer || !stranger)
    throw new Error('need more accounts');
  const { usdc, pix, give } = await tokens();
  const bond = await viem.deployContract('SkillBond', [
    usdc.address,
    pix.address,
    owner.account.address,
    arbiter.account.address,
    attestor.account.address,
    SETTINGS,
  ]);
  const at = (wallet: typeof seller) =>
    viem.getContractAt('SkillBond', bond.address, { client: { wallet } });
  const asSeller = await at(seller);
  const asArbiter = await at(arbiter);
  const asStranger = await at(stranger);
  await give(seller.account.address, 1000n * USD, 1000n * PIX_UNIT);
  await usdc.write.approve([bond.address, 1000n * USD], { account: seller.account });
  await pix.write.approve([bond.address, 1000n * PIX_UNIT], { account: seller.account });
  await asSeller.write.bond([SKILL, usdc.address, 50n * USD]);
  await asSeller.write.bond([SKILL, pix.address, 150n * PIX_UNIT]);

  const chainId = await (await viem.getPublicClient()).getChainId();
  const attest = async (
    over: Partial<{
      runId: Hex;
      skillId: Hex;
      seller: Address;
      buyer: Address;
      outcome: number;
      usdcAmount: bigint;
      pixAmount: bigint;
      deadline: bigint;
    }> = {},
    signer = attestor,
  ) => {
    const message = {
      runId: runId(1),
      skillId: SKILL,
      seller: getAddress(seller.account.address),
      buyer: getAddress(buyer.account.address),
      outcome: FAILED,
      usdcAmount: 2n * USD,
      pixAmount: 10n * PIX_UNIT,
      deadline: BigInt((await networkHelpers.time.latest()) + DAY),
      ...over,
    };
    const signature = await signer.signTypedData({
      domain: { name: 'PrivexSkillBond', version: '1', chainId, verifyingContract: bond.address },
      types: TYPES,
      primaryType: 'Attestation',
      message,
    });
    return [message, signature] as const;
  };
  const part = async (token: Address, index: 0 | 1) =>
    (await bond.read.bonds([SKILL, seller.account.address, token]))[index];
  return {
    ...{ owner, arbiter, attestor, seller, buyer, stranger, usdc, pix, give, bond, at },
    ...{ asSeller, asArbiter, asStranger, attest, part },
  };
}

type Ctx = Awaited<ReturnType<typeof setup>>;
const fails = (c: Ctx, call: Promise<unknown>, error: ContractErrorName<Ctx['bond']['abi']>) =>
  viem.assertions.revertWithCustomError(call, c.bond, error);

describe('SkillBond: bonding', () => {
  it('bonds both tokens, with a minimum in USDC only', async () => {
    const c = await setup();
    const me = c.seller.account.address;
    assert.equal(await c.part(c.usdc.address, ACTIVE), 50n * USD);
    assert.equal(await c.part(c.pix.address, ACTIVE), 150n * PIX_UNIT);
    assert.equal(await c.bond.read.isBonded([SKILL, me]), true);

    const other = keccak256(stringToHex('skill-2'));
    await fails(c, c.asSeller.write.bond([other, c.usdc.address, 19n * USD]), 'BelowMinimum');
    await c.asSeller.write.bond([other, c.pix.address, 1n]);
    assert.equal(await c.bond.read.isBonded([other, me]), false);
    await c.bond.write.setMinBond([other, 5n * USD]);
    await c.asSeller.write.bond([other, c.usdc.address, 5n * USD]);
    assert.equal(await c.bond.read.isBonded([other, me]), true);

    await fails(c, c.asSeller.write.bond([SKILL, c.usdc.address, 0n]), 'ZeroAmount');
    await fails(c, c.asSeller.write.bond([SKILL, c.bond.address, 1n]), 'UnknownToken');
    // A stranger's bond is their own: it never counts for, or touches, the seller's.
    assert.equal(await c.bond.read.isBonded([SKILL, c.stranger.account.address]), false);
    await fails(c, c.asStranger.write.requestUnbond([SKILL, c.usdc.address, 1n]), 'NotEnoughBond');
  });

  it('counts what arrived, not what was sent', async () => {
    const c = await setup();
    const fee = await viem.deployContract('MockFeeToken');
    const bond = await viem.deployContract('SkillBond', [
      c.usdc.address,
      fee.address,
      c.owner.account.address,
      c.arbiter.account.address,
      c.attestor.account.address,
      SETTINGS,
    ]);
    await fee.write.mint([c.owner.account.address, 1000n]);
    await fee.write.approve([bond.address, 1000n]);
    await bond.write.bond([SKILL, fee.address, 1000n]);
    const held = await bond.read.bonds([SKILL, c.owner.account.address, fee.address]);
    assert.equal(held[ACTIVE], 990n);
    assert.equal(await fee.read.balanceOf([bond.address]), 990n);
  });

  it('unbonds after the cooldown, and a later settings change does not move the date', async () => {
    const c = await setup();
    const before = await c.usdc.read.balanceOf([c.seller.account.address]);
    await fails(c, c.asSeller.write.withdraw([SKILL, c.usdc.address]), 'ZeroAmount');
    await c.asSeller.write.requestUnbond([SKILL, c.usdc.address, 40n * USD]);
    assert.equal(await c.bond.read.isBonded([SKILL, c.seller.account.address]), false);
    await c.bond.write.setSettings([{ ...SETTINGS, cooldown: 30n * BigInt(DAY) }]);
    await networkHelpers.time.increase(7 * DAY - 60);
    await fails(c, c.asSeller.write.withdraw([SKILL, c.usdc.address]), 'NotReady');
    await networkHelpers.time.increase(60);
    await c.asSeller.write.withdraw([SKILL, c.usdc.address]);
    assert.equal(await c.usdc.read.balanceOf([c.seller.account.address]), before + 40n * USD);
    await fails(c, c.asSeller.write.withdraw([SKILL, c.usdc.address]), 'ZeroAmount');

    await c.asSeller.write.requestUnbond([SKILL, c.usdc.address, 10n * USD]);
    await c.asSeller.write.cancelUnbond([SKILL, c.usdc.address]);
    assert.equal(await c.part(c.usdc.address, ACTIVE), 10n * USD);
    await networkHelpers.time.increase(31 * DAY);
    await fails(c, c.asSeller.write.withdraw([SKILL, c.usdc.address]), 'ZeroAmount');
  });
});

describe('SkillBond: slashing', () => {
  it('pays the buyer once the dispute window has passed', async () => {
    const c = await setup();
    const buyer = c.buyer.account.address;
    const [usdcBefore, pixBefore] = [
      await c.usdc.read.balanceOf([buyer]),
      await c.pix.read.balanceOf([buyer]),
    ];
    // Anyone may deliver the attestor's signature.
    await c.asStranger.write.slash(await c.attest());
    assert.equal(await c.part(c.usdc.address, ACTIVE), 48n * USD);
    await fails(c, c.asStranger.write.finalize([runId(1)]), 'WindowOpen');
    await networkHelpers.time.increase(3 * DAY + 1);
    await fails(c, c.asSeller.write.dispute([runId(1), zeroHash]), 'WindowClosed');
    await c.asStranger.write.finalize([runId(1)]);
    await fails(c, c.asStranger.write.finalize([runId(1)]), 'WrongState');
    await c.asStranger.write.collect([buyer, c.usdc.address]);
    await c.asStranger.write.collect([buyer, c.pix.address]);
    assert.equal(await c.usdc.read.balanceOf([buyer]), usdcBefore + 2n * USD);
    assert.equal(await c.pix.read.balanceOf([buyer]), pixBefore + 10n * PIX_UNIT);
    await fails(c, c.asStranger.write.collect([buyer, c.usdc.address]), 'ZeroAmount');
  });

  it('refuses replays, forgeries, expired signatures, successes and amounts above the cap', async () => {
    const c = await setup();
    const slash = async (...args: Parameters<Ctx['attest']>) =>
      c.asStranger.write.slash(await c.attest(...args));
    await slash();
    await fails(c, slash(), 'RunAlreadyClaimed');
    await fails(c, slash({ runId: runId(2) }, c.stranger), 'BadSignature');
    const [message, signature] = await c.attest({ runId: runId(2) });
    const theirs = { ...message, buyer: c.stranger.account.address };
    await fails(c, c.asStranger.write.slash([theirs, signature]), 'BadSignature');
    await fails(c, slash({ runId: runId(2), outcome: 0 }), 'NotAFailure');
    await fails(c, slash({ runId: runId(2), usdcAmount: 5n * USD + 1n }), 'AboveCap');
    await fails(c, slash({ runId: runId(2), pixAmount: 100n * PIX_UNIT + 1n }), 'AboveCap');
    await fails(c, slash({ runId: runId(2), deadline: 1n }), 'SignatureExpired');
    await fails(c, slash({ runId: runId(2), usdcAmount: 0n, pixAmount: 0n }), 'NotEnoughBond');

    // The same signature does not work on another SkillBond.
    const twin = await viem.deployContract('SkillBond', [
      c.usdc.address,
      c.pix.address,
      c.owner.account.address,
      c.arbiter.account.address,
      c.attestor.account.address,
      SETTINGS,
    ]);
    await viem.assertions.revertWithCustomError(
      twin.write.slash([message, signature]),
      twin,
      'BadSignature',
    );
    // A claim that was given back cannot be opened again either.
    await c.asArbiter.write.voidClaims([[runId(1)]]);
    await fails(c, slash(), 'RunAlreadyClaimed');
  });

  it('reaches money that is unbonding, and never takes more than the bond', async () => {
    const c = await setup();
    await c.asSeller.write.requestUnbond([SKILL, c.usdc.address, 47n * USD]);
    await c.asStranger.write.slash(await c.attest({ usdcAmount: 5n * USD, pixAmount: 0n }));
    assert.equal(await c.part(c.usdc.address, ACTIVE), 0n);
    assert.equal(await c.part(c.usdc.address, UNBONDING), 45n * USD);
    await networkHelpers.time.increase(7 * DAY);
    await c.asSeller.write.withdraw([SKILL, c.usdc.address]);
    await fails(
      c,
      c.asStranger.write.slash(await c.attest({ runId: runId(2), pixAmount: 0n })),
      'NotEnoughBond',
    );
    // The claim opened before the withdrawal is still paid in full.
    await c.asStranger.write.finalize([runId(1)]);
    assert.equal(await c.bond.read.owed([c.buyer.account.address, c.usdc.address]), 5n * USD);
  });
});

describe('SkillBond: disputes and roles', () => {
  it('lets the arbiter decide a dispute, and gives the money back when it stays silent', async () => {
    const c = await setup();
    const buyer = c.buyer.account.address;
    for (const n of [1, 2, 3])
      await c.asStranger.write.slash(await c.attest({ runId: runId(n), pixAmount: 0n }));
    await fails(c, c.asStranger.write.dispute([runId(1), zeroHash]), 'NotSeller');
    for (const n of [1, 2, 3]) await c.asSeller.write.dispute([runId(n), zeroHash]);
    await fails(c, c.asStranger.write.resolve([runId(1), true]), 'NotArbiter');
    await c.asArbiter.write.resolve([runId(1), true]);
    await c.asArbiter.write.resolve([runId(2), false]);
    assert.equal(await c.bond.read.owed([buyer, c.usdc.address]), 2n * USD);
    assert.equal(await c.part(c.usdc.address, ACTIVE), 46n * USD);

    await fails(c, c.asStranger.write.finalize([runId(3)]), 'WindowOpen');
    await networkHelpers.time.increase(14 * DAY + 1);
    await fails(c, c.asArbiter.write.resolve([runId(3), true]), 'WindowClosed');
    await c.asStranger.write.finalize([runId(3)]);
    assert.equal(await c.part(c.usdc.address, ACTIVE), 48n * USD);
    assert.equal(await c.bond.read.owed([buyer, c.usdc.address]), 2n * USD);
  });

  it('contains a leaked attestor key', async () => {
    const c = await setup();
    const thief = c.stranger.account.address;
    for (const n of [1, 2])
      await c.asStranger.write.slash(await c.attest({ runId: runId(n), buyer: thief }));
    await fails(c, c.asStranger.write.revokeAttestor(), 'NotArbiter');
    await c.asArbiter.write.revokeAttestor();
    await fails(c, c.asStranger.write.slash(await c.attest({ runId: runId(3) })), 'BadSignature');
    await fails(c, c.asStranger.write.voidClaims([[runId(1)]]), 'NotArbiter');
    await c.asArbiter.write.voidClaims([[runId(1), runId(2)]]);
    assert.equal(await c.part(c.usdc.address, ACTIVE), 50n * USD);
    assert.equal(await c.part(c.pix.address, ACTIVE), 150n * PIX_UNIT);
  });

  it('pauses money movements, but not disputes; the owner can lift a pause', async () => {
    const c = await setup();
    await c.asStranger.write.slash(await c.attest());
    await fails(c, c.bond.write.pause(), 'NotArbiter');
    await c.asArbiter.write.pause();
    await fails(c, c.asSeller.write.bond([SKILL, c.usdc.address, USD]), 'EnforcedPause');
    await fails(c, c.asSeller.write.withdraw([SKILL, c.usdc.address]), 'EnforcedPause');
    await fails(c, c.asStranger.write.finalize([runId(1)]), 'EnforcedPause');
    await fails(c, c.asStranger.write.slash(await c.attest({ runId: runId(2) })), 'EnforcedPause');
    await c.asSeller.write.dispute([runId(1), zeroHash]);
    await fails(c, c.asStranger.write.unpause(), 'NotArbiter');
    await c.bond.write.unpause();
  });

  it('keeps settings inside fixed limits, changed only through the timelock', async () => {
    const c = await setup();
    const day = BigInt(DAY);
    for (const bad of [
      { ...SETTINGS, disputeWindow: day - 1n },
      { ...SETTINGS, disputeWindow: 7n * day },
      { ...SETTINGS, cooldown: 30n * day + 1n },
    ])
      await fails(c, c.bond.write.setSettings([bad]), 'BadSettings');
    await fails(
      c,
      c.asArbiter.write.setAttestor([c.stranger.account.address]),
      'OwnableUnauthorizedAccount',
    );

    const safe = c.arbiter.account;
    const delay = 2n * day;
    const lock = await viem.deployContract('TestTimelock', [delay, [safe.address], [safe.address]]);
    const run = async (data: Hex) => {
      const call = [c.bond.address, 0n, data, zeroHash, zeroHash] as const;
      await lock.write.schedule([...call, delay], { account: safe });
      await viem.assertions.revertWithCustomError(
        lock.write.execute([...call], { account: safe }),
        lock,
        'TimelockUnexpectedOperationState',
      );
      await networkHelpers.time.increase(2 * DAY);
      await lock.write.execute([...call], { account: safe });
    };
    const { abi } = c.bond;
    await c.bond.write.transferOwnership([lock.address]);
    await run(encodeFunctionData({ abi, functionName: 'acceptOwnership' }));
    assert.equal(getAddress(await c.bond.read.owner()), getAddress(lock.address));
    await fails(c, c.bond.write.setSettings([SETTINGS]), 'OwnableUnauthorizedAccount');
    const next = { ...SETTINGS, maxSlashUsdc: 9n * USD };
    await run(encodeFunctionData({ abi, functionName: 'setSettings', args: [next] }));
    assert.equal((await c.bond.read.settings())[3], 9n * USD);
  });

  it('always holds exactly what it owes, through a long random sequence', async () => {
    const c = await setup();
    const [buyer, token] = [c.buyer.account.address, c.usdc.address];
    // A fixed seed: a failure repeats.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const usd = () => BigInt(1 + rnd(5)) * USD;
    let runs = 0;
    let done = 0;
    const open = new Set<Hex>();
    for (let i = 0; i < 150; i++) {
      const any = [...open][rnd(Math.max(1, open.size))] ?? runId(0);
      const steps = [
        () => c.asSeller.write.bond([SKILL, token, usd()]),
        async () => {
          const all = rnd(2) === 0;
          const amount = all ? await c.part(token, ACTIVE) : usd();
          return c.asSeller.write.requestUnbond([SKILL, token, amount]);
        },
        () => c.asSeller.write.cancelUnbond([SKILL, token]),
        () => c.asSeller.write.withdraw([SKILL, token]),
        async () => {
          const id = runId(`random-${String(++runs)}`);
          await c.asStranger.write.slash(
            await c.attest({ runId: id, usdcAmount: usd(), pixAmount: 0n }),
          );
          open.add(id);
        },
        () => c.asSeller.write.dispute([any, zeroHash]),
        () => c.asArbiter.write.resolve([any, rnd(2) === 0]),
        () => c.asStranger.write.finalize([any]),
        () => c.asStranger.write.collect([buyer, token]),
        () => networkHelpers.time.increase(rnd(5 * DAY) + 1),
      ];
      // Steps that make no sense at this point revert; they must not change anything either.
      await steps[rnd(steps.length)]?.().then(
        () => done++,
        (err: unknown) => {
          assert.match(String(err), /revert/i);
        },
      );
      let due =
        (await c.part(token, ACTIVE)) +
        (await c.part(token, UNBONDING)) +
        (await c.bond.read.owed([buyer, token]));
      for (const id of open) {
        const claim = await c.bond.read.claims([id]);
        if (claim[6] === 1 || claim[6] === 2) due += claim[3];
      }
      assert.equal(await c.usdc.read.balanceOf([c.bond.address]), due, `step ${String(i)}`);
    }
    assert.ok(done > 60 && open.size > 5, `only ${String(done)} steps worked`);
  });
});
