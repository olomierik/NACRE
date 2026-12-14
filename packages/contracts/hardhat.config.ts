import hardhatNetworkHelpers from '@nomicfoundation/hardhat-network-helpers';
import hardhatNodeTestRunner from '@nomicfoundation/hardhat-node-test-runner';
import hardhatViem from '@nomicfoundation/hardhat-viem';
import hardhatViemAssertions from '@nomicfoundation/hardhat-viem-assertions';
import { defineConfig } from 'hardhat/config';

export default defineConfig({
  plugins: [hardhatViem, hardhatViemAssertions, hardhatNetworkHelpers, hardhatNodeTestRunner],
  solidity: {
    version: '0.8.28',
    // Base (and Base Sepolia) support Cancun opcodes, which ReentrancyGuardTransient needs.
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun' },
  },
  // A local copy of Base for `BASE_FORK_URL=<rpc> pnpm test`; nothing is sent to Base.
  ...(process.env.BASE_FORK_URL
    ? {
        // Hardhat does not know when Base upgraded. Only recent blocks are read here.
        chainDescriptors: {
          8453: {
            name: 'Base',
            chainType: 'op' as const,
            hardforkHistory: { isthmus: { blockNumber: 0 } },
          },
        },
        networks: {
          baseFork: {
            type: 'edr-simulated' as const,
            chainType: 'op' as const,
            forking: { url: process.env.BASE_FORK_URL },
          },
        },
      }
    : {}),
});
