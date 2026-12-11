import 'server-only';
/**
 * Sign-In with Ethereum (EIP-4361, https://eips.ethereum.org/EIPS/eip-4361).
 *
 * - The nonce is issued by the server, stored in the VerificationToken table and deleted
 *   on use, so a signed message works once and only within 10 minutes.
 * - Message parsing and signature checks come from viem (viem/siwe, verifyMessage); we do
 *   not implement any cryptography here.
 * - EOAs are checked offline (ecrecover). Smart-contract wallets (ERC-1271 / ERC-6492) are
 *   checked on the chain named in the message, for the chains listed below.
 */
import { randomBytes } from 'node:crypto';
import { PUBLIC_RPC_BY_CHAIN, ROBINHOOD_CHAIN_ID } from '@aetherpay/core';
import { createPublicClient, defineChain, getAddress, http, verifyMessage, type Chain } from 'viem';
import { arbitrum, base, mainnet } from 'viem/chains';
import { parseSiweMessage, validateSiweMessage } from 'viem/siwe';
import { prisma } from '@/lib/db';

const NONCE_TTL_MS = 10 * 60_000;
const IDENTIFIER = 'siwe';

const robinhood = defineChain({
  id: ROBINHOOD_CHAIN_ID,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [PUBLIC_RPC_BY_CHAIN[ROBINHOOD_CHAIN_ID] ?? ''] } },
});
const SMART_WALLET_CHAINS: Record<number, Chain> = {
  [mainnet.id]: mainnet,
  [base.id]: base,
  [arbitrum.id]: arbitrum,
  [robinhood.id]: robinhood,
};

/** A fresh single-use nonce (alphanumeric, as EIP-4361 requires). */
export async function issueNonce(): Promise<string> {
  const nonce = randomBytes(16).toString('hex');
  const now = new Date();
  await prisma.verificationToken.deleteMany({
    where: { identifier: IDENTIFIER, expires: { lt: now } },
  });
  await prisma.verificationToken.create({
    data: { identifier: IDENTIFIER, token: nonce, expires: new Date(now.getTime() + NONCE_TTL_MS) },
  });
  return nonce;
}

async function signatureMatches(
  address: `0x${string}`,
  message: string,
  signature: `0x${string}`,
  chainId: number,
): Promise<boolean> {
  try {
    if (await verifyMessage({ address, message, signature })) return true;
  } catch {
    // Not a plain 65-byte EOA signature; try the smart-wallet path.
  }
  const chain = SMART_WALLET_CHAINS[chainId];
  if (!chain) return false;
  try {
    const client = createPublicClient({ chain, transport: http(undefined, { timeout: 8_000 }) });
    return await client.verifyMessage({ address, message, signature });
  } catch {
    return false;
  }
}

/**
 * Checks a signed SIWE message for this site. Returns the checksummed wallet address, or
 * null for anything invalid (wrong domain, expired, reused nonce, bad signature).
 */
export async function verifyWalletSignIn(input: {
  message: string;
  signature: string;
  host: string;
}): Promise<`0x${string}` | null> {
  if (input.message.length > 2_000 || !/^0x[0-9a-fA-F]{130,}$/.test(input.signature)) return null;
  const fields = parseSiweMessage(input.message);
  if (!fields.address || !fields.nonce || !fields.chainId || !fields.issuedAt) return null;
  const now = new Date();
  if (
    !validateSiweMessage({ message: fields, domain: input.host, nonce: fields.nonce, time: now })
  ) {
    return null;
  }
  // Issued within the nonce lifetime (and not in the future, allowing small clock skew).
  const age = now.getTime() - fields.issuedAt.getTime();
  if (age > NONCE_TTL_MS || age < -60_000) return null;
  if (fields.uri && new URL(fields.uri).host !== input.host) return null;

  const address = getAddress(fields.address);
  const ok = await signatureMatches(
    address,
    input.message,
    input.signature as `0x${string}`,
    fields.chainId,
  );
  if (!ok) return null;

  // Consume the nonce last, so a bad signature cannot burn someone else's nonce.
  const used = await prisma.verificationToken.deleteMany({
    where: { identifier: IDENTIFIER, token: fields.nonce, expires: { gt: now } },
  });
  return used.count === 1 ? address : null;
}

/** The user for a wallet, created on first sign-in (no email, no password). */
export async function userForWallet(address: `0x${string}`) {
  const account = await prisma.account.findUnique({
    where: { provider_providerAccountId: { provider: 'wallet', providerAccountId: address } },
    include: { user: true },
  });
  if (account) return account.user;
  return prisma.user.create({
    data: {
      name: address,
      accounts: { create: { type: 'credentials', provider: 'wallet', providerAccountId: address } },
    },
  });
}

export function shortAddress(a: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}
