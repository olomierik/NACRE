import hardhatNetworkHelpers from '@nomicfoundation/hardhat-network-helpers';
import hardhatNodeTestRunner from '@nomicfoundation/hardhat-node-test-runner';
import hardhatViem from '@nomicfoundation/hardhat-viem';
import hardhatViemAssertions from '@nomicfoundation/hardhat-viem-assertions';
import { defineConfig } from 'hardhat/config';

export default defineConfig({
  plugins: [hardhatViem, hardhatViemAssertions, hardhatNetworkHelpers, hardhatNodeTestRunner],
  networks: {
    // Local copy of Arbitrum One for test/fork.test.ts (run with FORK_RPC_URL set).
    arbitrumFork: {
      type: 'edr-simulated',
      chainType: 'generic',
      chainId: 42161,
      forking: { url: process.env.FORK_RPC_URL ?? 'https://arb1.arbitrum.io/rpc' },
    },
  },
  solidity: {
    version: '0.8.28',
    // Arbitrum One and Robinhood Chain (Arbitrum Orbit) both support Cancun opcodes.
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun' },
  },
});
