// Deploys the five guarantee contracts behind UUPS proxies, wires them together, adds the
// first monitors, and hands ownership to the governance multisig (Ownable2Step: the multisig
// must then call acceptOwnership on each contract).
//
//   pnpm --filter @aetherpay/contracts build
//   DEPLOYER_PRIVATE_KEY=0x… OWNER=0x… GUARDIAN=0x… ARBITRATOR=0x… TREASURY=0x… \
//   MONITORS=0xa…,0xb…,0xc… node packages/contracts/scripts/deploy.mjs
//
// Base Sepolia (84532) by default. Base mainnet (CHAIN_ID=8453) also needs CONFIRM_MAINNET=yes:
// the contracts are unaudited until the external audit is done.
// DEPLOYER_PRIVATE_KEY is a secret: pass it from your shell or secret store, never a file in git.
import { getChain } from '@aetherpay/core';
import { createPublicClient, createWalletClient, encodeFunctionData, getAddress, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia, hardhat } from 'viem/chains';
import {
  bondedProxyAbi,
  bondedProxyBytecode,
  bondVaultAbi,
  bondVaultBytecode,
  disputeCourtAbi,
  disputeCourtBytecode,
  guaranteeRegistryAbi,
  guaranteeRegistryBytecode,
  monitorStakingAbi,
  monitorStakingBytecode,
  settlementAbi,
  settlementBytecode,
} from '../dist/index.js';

const env = process.env;
const chainId = Number(env.CHAIN_ID ?? 84532);
// 31337: a local `hardhat node`, for trying the script (pass USDC and RPC_URL).
const chain = { 8453: base, 84532: baseSepolia, 31337: hardhat }[chainId];
if (!chain) throw new Error('CHAIN_ID must be 8453 (Base) or 84532 (Base Sepolia)');
if (chainId === 8453 && env.CONFIRM_MAINNET !== 'yes') {
  throw new Error('Set CONFIRM_MAINNET=yes to deploy the unaudited contracts to Base mainnet');
}

function addr(name, fallback) {
  const v = env[name] ?? fallback;
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${name} must be a 0x address`);
  return getAddress(v);
}

const key = env.DEPLOYER_PRIVATE_KEY;
if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error('DEPLOYER_PRIVATE_KEY is required');
const account = privateKeyToAccount(key);
const owner = addr('OWNER');
const guardian = addr('GUARDIAN');
const arbitrator = addr('ARBITRATOR');
const treasury = addr('TREASURY');
const usdc = addr('USDC', getChain(`eip155:${String(chainId)}`)?.usdc.address);
const monitors = (env.MONITORS ?? '')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean)
  .map((m, i) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(m)) throw new Error(`MONITORS[${String(i)}] is not an address`);
    return getAddress(m);
  });
if (monitors.length < 3) throw new Error('MONITORS needs at least 3 addresses (2/3 must sign)');

const transport = http(env.RPC_URL);
const pub = createPublicClient({ chain, transport });
const wallet = createWalletClient({ account, chain, transport });
const me = account.address;

async function deploy(label, abi, bytecode, args = []) {
  const hash = await wallet.deployContract({ abi, bytecode, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success' || !r.contractAddress) throw new Error(`${label}: deploy failed`);
  console.error(`${label}: ${r.contractAddress}`);
  return r.contractAddress;
}

async function proxy(label, abi, bytecode, args) {
  const impl = await deploy(`${label} implementation`, abi, bytecode);
  const init = encodeFunctionData({ abi, functionName: 'initialize', args });
  return deploy(`${label} proxy`, bondedProxyAbi, bondedProxyBytecode, [impl, init]);
}

async function call(label, address, abi, functionName, args) {
  const hash = await wallet.writeContract({ address, abi, functionName, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} failed`);
  console.error(`${label}: ok`);
}

// The deployer owns everything while wiring, then proposes the multisig as owner.
const registry = await proxy('GuaranteeRegistry', guaranteeRegistryAbi, guaranteeRegistryBytecode, [
  me,
  guardian,
]);
const bondVault = await proxy('BondVault', bondVaultAbi, bondVaultBytecode, [
  me,
  guardian,
  usdc,
  registry,
  treasury,
]);
const monitorStaking = await proxy('MonitorStaking', monitorStakingAbi, monitorStakingBytecode, [
  me,
  guardian,
  usdc,
  treasury,
]);
const settlement = await proxy('Settlement', settlementAbi, settlementBytecode, [
  me,
  guardian,
  usdc,
  registry,
  bondVault,
  monitorStaking,
  treasury,
]);
const disputeCourt = await proxy('DisputeCourt', disputeCourtAbi, disputeCourtBytecode, [
  me,
  guardian,
  usdc,
  registry,
  settlement,
  monitorStaking,
  arbitrator,
  treasury,
]);

await call('registry.setBondVault', registry, guaranteeRegistryAbi, 'setBondVault', [bondVault]);
await call('bondVault.setSettlement', bondVault, bondVaultAbi, 'setSettlement', [settlement]);
await call('settlement.setCourt', settlement, settlementAbi, 'setCourt', [disputeCourt]);
await call('monitorStaking.setSlasher', monitorStaking, monitorStakingAbi, 'setSlasher', [
  disputeCourt,
]);
for (const m of monitors) {
  await call(`monitorStaking.addMonitor(${m})`, monitorStaking, monitorStakingAbi, 'addMonitor', [
    m,
  ]);
}
for (const [label, address, abi] of [
  ['GuaranteeRegistry', registry, guaranteeRegistryAbi],
  ['BondVault', bondVault, bondVaultAbi],
  ['MonitorStaking', monitorStaking, monitorStakingAbi],
  ['Settlement', settlement, settlementAbi],
  ['DisputeCourt', disputeCourt, disputeCourtAbi],
]) {
  await call(`${label}.transferOwnership`, address, abi, 'transferOwnership', [owner]);
}

console.error(`\nNow the multisig ${owner} calls acceptOwnership() on each contract.`);
console.error('Set these on the API, the dashboard and the monitors:\n');
console.log(
  [
    `BONDED_CHAIN_ID=${String(chainId)}`,
    `BONDED_REGISTRY=${registry}`,
    `BONDED_BOND_VAULT=${bondVault}`,
    `BONDED_MONITOR_STAKING=${monitorStaking}`,
    `BONDED_SETTLEMENT=${settlement}`,
    `BONDED_DISPUTE_COURT=${disputeCourt}`,
  ].join('\n'),
);
