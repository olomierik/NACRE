/**
 * ERC-8004 "Trustless Agents" identity (https://eips.ethereum.org/EIPS/eip-8004, Draft).
 *
 * The Identity Registry is an upgradeable ERC-721: `register(string agentURI)` mints the agent
 * id to the caller. Addresses from https://github.com/erc-8004/erc-8004-contracts, checked on
 * chain 2026-12-12: the proxy has code on Base and Arbitrum and `name()` returns
 * "AgentIdentity".
 */
import { BRAND } from './brand.js';
export const ERC8004_IDENTITY_REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' as const;

/** Chains we offer registration on (same registry address on each). */
export const ERC8004_CHAINS: Readonly<Record<number, { name: string; explorer: string }>> = {
  8453: { name: 'Base', explorer: 'https://basescan.org' },
  42161: { name: 'Arbitrum', explorer: 'https://arbiscan.io' },
};

export const erc8004RegistryAbi = [
  {
    type: 'function',
    name: 'register',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'agentURI', type: 'string' }],
    outputs: [{ name: 'agentId', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'tokenURI',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'string' }],
  },
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'event',
    name: 'Transfer',
    inputs: [
      { name: 'from', type: 'address', indexed: true },
      { name: 'to', type: 'address', indexed: true },
      { name: 'tokenId', type: 'uint256', indexed: true },
    ],
  },
] as const;

export interface Erc8004Identity {
  chainId: number;
  agentId: string;
  registry: string;
  txHash: string;
}

/** The agent registration file (EIP-8004 "registration-v1") served at the agent's URI. */
export function erc8004Registration(input: {
  name: string;
  description: string | null;
  profileUrl: string;
  mcpUrl: string;
  image: string;
  identity: Erc8004Identity | null;
}) {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: input.name,
    description:
      input.description ??
      `${input.name}: an AI agent whose spending and trading limits are sealed with ${BRAND}.`,
    image: input.image,
    services: [
      { name: 'web', endpoint: input.profileUrl },
      { name: 'MCP', endpoint: input.mcpUrl, version: '2025-06-18' },
    ],
    x402Support: true,
    active: true,
    registrations: input.identity
      ? [
          {
            agentId: Number(input.identity.agentId),
            agentRegistry: `eip155:${String(input.identity.chainId)}:${input.identity.registry}`,
          },
        ]
      : [],
    supportedTrust: ['reputation'],
  };
}
