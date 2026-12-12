'use server';

import { lookup } from 'node:dns/promises';
import {
  ALERT_FORMATS,
  DEFAULT_ALERT_EVENTS,
  ERC8004_CHAINS,
  ERC8004_IDENTITY_REGISTRY,
  erc8004RegistryAbi,
  generateWebhookSecret,
  isPublicAddress,
  normalizeX402Manifest,
  parseAlertTarget,
  validateOutboundUrl,
  x402ManifestUrl,
  type AlertFormat,
  type Erc8004Identity,
} from '@aetherpay/core';
import {
  BillingError,
  encryptSecret,
  loadEncryptionKey,
  recordPlanPayment,
  slugify,
  viemPlanReader,
} from '@aetherpay/db';
import { revalidatePath } from 'next/cache';
import { createPublicClient, decodeEventLog, http, isHash, zeroAddress } from 'viem';
import { arbitrum, base } from 'viem/chains';
import { audit, requireProject } from '@/lib/access';
import { prisma } from '@/lib/db';
import { overLimit, projectPlan, treasuryAddress } from '@/lib/plan';
import { fail, str, type ActionState } from './state';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'https://api.privex.world';

/** The wallet the signed-in user signed in with (lib/siwe.ts stores it as the account id). */
async function userWallet(userId: string): Promise<`0x${string}` | null> {
  const a = await prisma.account.findFirst({
    where: { userId, provider: 'wallet' },
    select: { providerAccountId: true },
  });
  const addr = a?.providerAccountId ?? '';
  return /^0x[0-9a-fA-F]{40}$/.test(addr) ? (addr as `0x${string}`) : null;
}

// ---------------------------------------------------------------- alerts

export async function createAlert(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const format = str(form, 'format') as AlertFormat;
    if (!ALERT_FORMATS.includes(format)) return { error: 'Choose Slack, Discord or Telegram' };
    const parsed = parseAlertTarget(format, {
      url: str(form, 'url'),
      token: str(form, 'token'),
      chatId: str(form, 'chatId'),
    });
    if ('error' in parsed) return { error: parsed.error };
    const limit = overLimit(
      await projectPlan(projectId),
      'alertChannels',
      await prisma.webhookEndpoint.count({ where: { projectId, format: { not: 'json' } } }),
    );
    if (limit) return { error: limit };
    const key = loadEncryptionKey();
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        projectId,
        url: parsed.label,
        description: str(form, 'description').slice(0, 200) || null,
        events: [...DEFAULT_ALERT_EVENTS],
        format,
        targetEncrypted: encryptSecret(JSON.stringify(parsed.target), key),
        secretEncrypted: encryptSecret(generateWebhookSecret(), key),
      },
    });
    await audit(projectId, user.id, 'alert.created', endpoint.id, { format });
    revalidatePath(`/projects/${projectId}/alerts`);
    return { ok: 'Alert channel added. Press “Send test” to check it.' };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteAlert(projectId: string, endpointId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.webhookEndpoint.deleteMany({
    where: { id: endpointId, projectId, format: { not: 'json' } },
  });
  await audit(projectId, user.id, 'alert.deleted', endpointId);
  revalidatePath(`/projects/${projectId}/alerts`);
}

// ---------------------------------------------------------------- plan

export async function confirmPlanPayment(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const treasury = treasuryAddress();
    if (!treasury) return { error: 'Payments are not open yet.' };
    const payer = await userWallet(user.id);
    if (!payer) return { error: 'Sign in with a wallet to pay.' };
    const chainId = Number(str(form, 'chainId'));
    const r = await recordPlanPayment(prisma, viemPlanReader(), {
      projectId,
      userId: user.id,
      chainId,
      txHash: str(form, 'txHash'),
      treasury,
      payer,
    });
    revalidatePath(`/projects/${projectId}/plan`);
    return {
      ok: `Thank you. Pro is active until ${r.paidUntil.toUTCString().slice(5, 16)} (${String(r.months)} month${r.months === 1 ? '' : 's'}).`,
    };
  } catch (err) {
    if (err instanceof BillingError) return { error: err.message };
    return fail(err);
  }
}

// ---------------------------------------------------------------- marketplace listings

async function assertPublicHost(host: string): Promise<void> {
  const addrs = await lookup(host, { all: true });
  if (addrs.length === 0 || addrs.some((a) => !isPublicAddress(a.address))) {
    throw new Error('That host is not publicly reachable.');
  }
}

export async function addListing(
  projectId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const manifestUrl = x402ManifestUrl(str(form, 'url'));
    if (!manifestUrl)
      return { error: 'Enter your API’s https address, e.g. https://api.example.com' };
    const url = validateOutboundUrl(manifestUrl, false);
    const limit = overLimit(
      await projectPlan(projectId),
      'listings',
      await prisma.serviceListing.count({ where: { projectId } }),
    );
    if (limit) return { error: limit };
    if (await prisma.serviceListing.findUnique({ where: { manifestUrl } })) {
      return { error: 'That API is already listed.' };
    }
    await assertPublicHost(url.hostname);
    let raw: unknown;
    try {
      const res = await fetch(manifestUrl, {
        signal: AbortSignal.timeout(8_000),
        headers: { accept: 'application/json' },
        redirect: 'error',
        cache: 'no-store',
      });
      if (!res.ok) return { error: `${manifestUrl} answered HTTP ${String(res.status)}.` };
      const text = await res.text();
      if (text.length > 512_000) return { error: 'The manifest is larger than 500 KB.' };
      raw = JSON.parse(text) as unknown;
    } catch {
      return { error: `Could not read JSON from ${manifestUrl}.` };
    }
    const m = normalizeX402Manifest(manifestUrl, raw);
    if (!m) return { error: 'The manifest is not a valid x402 manifest.' };
    if (m.endpoints.length === 0) {
      return {
        error:
          'No endpoint takes USDC with the “exact” scheme on Base, Arbitrum, Ethereum or Robinhood Chain, so agents could not pay it.',
      };
    }
    const listing = await prisma.serviceListing.create({
      data: {
        projectId,
        manifestUrl,
        name: m.name.slice(0, 80),
        endpoints: JSON.parse(JSON.stringify(m.endpoints)) as object,
        lastCheckedAt: new Date(),
      },
    });
    await audit(projectId, user.id, 'listing.created', listing.id, { manifestUrl });
    revalidatePath(`/projects/${projectId}/listings`);
    return {
      ok: `Listed ${m.name} with ${String(m.endpoints.length)} paid endpoint${m.endpoints.length === 1 ? '' : 's'}. It appears in the marketplace within the hour.`,
    };
  } catch (err) {
    return fail(err);
  }
}

export async function removeListing(projectId: string, listingId: string): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  await prisma.serviceListing.deleteMany({ where: { id: listingId, projectId } });
  await audit(projectId, user.id, 'listing.deleted', listingId);
  revalidatePath(`/projects/${projectId}/listings`);
}

// ---------------------------------------------------------------- agent profile + ERC-8004

export async function setAgentPublic(
  projectId: string,
  agentId: string,
  makePublic: boolean,
): Promise<void> {
  const { user } = await requireProject(projectId, 'ADMIN');
  const agent = await prisma.agent.findFirstOrThrow({ where: { id: agentId, projectId } });
  if (makePublic && !agent.publicSlug) {
    const baseSlug = slugify(agent.name);
    let slug = baseSlug;
    for (let i = 2; await prisma.agent.findUnique({ where: { publicSlug: slug } }); i++) {
      slug = `${baseSlug.slice(0, 36)}-${String(i)}`;
    }
    await prisma.agent.update({
      where: { id: agentId },
      data: { publicSlug: slug, publicSince: new Date() },
    });
  } else if (!makePublic && agent.publicSlug && !agent.erc8004) {
    await prisma.agent.update({
      where: { id: agentId },
      data: { publicSlug: null, publicSince: null },
    });
  }
  await audit(projectId, user.id, makePublic ? 'agent.public' : 'agent.private', agentId);
  revalidatePath(`/projects/${projectId}/agents/${agentId}`);
}

const ERC8004_CLIENTS = {
  8453: { chain: base, rpc: 'https://mainnet.base.org' },
  42161: { chain: arbitrum, rpc: 'https://arb1.arbitrum.io/rpc' },
} as const;

/** Verifies an ERC-8004 register() transaction sent by the signed-in wallet, then stores it. */
export async function confirmErc8004(
  projectId: string,
  agentId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const { user } = await requireProject(projectId, 'ADMIN');
    const agent = await prisma.agent.findFirst({ where: { id: agentId, projectId } });
    if (!agent?.publicSlug) return { error: 'Make the agent public first.' };
    const chainId = Number(str(form, 'chainId'));
    const txHash = str(form, 'txHash');
    const cfg = ERC8004_CLIENTS[chainId as keyof typeof ERC8004_CLIENTS] as
      (typeof ERC8004_CLIENTS)[keyof typeof ERC8004_CLIENTS] | undefined;
    if (!cfg || !ERC8004_CHAINS[chainId]) return { error: 'Use Base or Arbitrum.' };
    if (!isHash(txHash)) return { error: 'That is not a transaction hash.' };
    const wallet = await userWallet(user.id);
    if (!wallet) return { error: 'Sign in with a wallet first.' };
    const client = createPublicClient({
      chain: cfg.chain,
      transport: http(cfg.rpc, { timeout: 10_000, retryCount: 2 }),
    });
    const receipt = await client.getTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') return { error: 'That transaction failed on chain.' };
    let tokenId: bigint | null = null;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== ERC8004_IDENTITY_REGISTRY.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: erc8004RegistryAbi, data: log.data, topics: log.topics });
        // The ABI's only event is Transfer, so anything else fails to decode.
        if (ev.args.from === zeroAddress && ev.args.to.toLowerCase() === wallet.toLowerCase()) {
          tokenId = ev.args.tokenId;
        }
      } catch {
        // Other registry events.
      }
    }
    if (tokenId === null) {
      return { error: 'No ERC-8004 identity was minted to your wallet in that transaction.' };
    }
    const expected = `${API_URL}/v1/public/agents/${agent.publicSlug}/erc8004.json`;
    const uri = await client.readContract({
      address: ERC8004_IDENTITY_REGISTRY,
      abi: erc8004RegistryAbi,
      functionName: 'tokenURI',
      args: [tokenId],
    });
    if (uri !== expected) return { error: `That identity points to ${uri}, not this agent.` };
    const identity: Erc8004Identity = {
      chainId,
      agentId: tokenId.toString(),
      registry: ERC8004_IDENTITY_REGISTRY,
      txHash,
    };
    await prisma.agent.update({
      where: { id: agentId },
      data: { erc8004: JSON.parse(JSON.stringify(identity)) as object },
    });
    await audit(projectId, user.id, 'agent.erc8004', agentId, { ...identity });
    revalidatePath(`/projects/${projectId}/agents/${agentId}`);
    return { ok: `Registered as ERC-8004 agent #${identity.agentId}.` };
  } catch (err) {
    return fail(err);
  }
}
