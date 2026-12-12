/**
 * Pro plan payments: the user sends USDC from their own wallet to the treasury address, then
 * submits the transaction hash. We read the receipt on chain and credit whole months for the
 * USDC that reached the treasury in that transaction. Each hash counts once (unique index),
 * and every credit is its own PlanPayment row (append-only).
 */
import { BRAND, getChain, proExtension } from '@aetherpay/core';
import {
  createPublicClient,
  erc20Abi,
  fallback,
  getAddress,
  http,
  parseEventLogs,
  type Chain,
  type Log,
} from 'viem';
import { arbitrum, base } from 'viem/chains';
import type { PrismaClient } from './generated/prisma/client.js';

/** Chains Pro can be paid on, with their native USDC (from the core chain registry). */
export const PLAN_PAYMENT_CHAINS: Readonly<Record<number, { chain: Chain; usdc: `0x${string}` }>> =
  Object.fromEntries(
    [base, arbitrum].map((c) => {
      const info = getChain(`eip155:${String(c.id)}`);
      if (!info) throw new Error(`chain ${String(c.id)} missing from the registry`);
      return [c.id, { chain: c, usdc: getAddress(info.usdc.address) }];
    }),
  );

export interface ReceiptView {
  status: 'success' | 'reverted';
  logs: Log[];
}

export interface PlanPaymentReader {
  receipt(chainId: number, hash: `0x${string}`): Promise<ReceiptView | null>;
}

export function viemPlanReader(
  rpcUrls: (chainId: number) => readonly string[] = () => [],
): PlanPaymentReader {
  const clients = new Map<number, ReturnType<typeof createPublicClient>>();
  const client = (chainId: number) => {
    let c = clients.get(chainId);
    if (!c) {
      const cfg = PLAN_PAYMENT_CHAINS[chainId];
      if (!cfg) throw new Error('Unsupported chain');
      const urls = rpcUrls(chainId);
      c = createPublicClient({
        chain: cfg.chain,
        transport:
          urls.length > 0
            ? fallback(urls.map((u) => http(u, { timeout: 10_000, retryCount: 1 })))
            : http(undefined, { timeout: 10_000, retryCount: 1 }),
      });
      clients.set(chainId, c);
    }
    return c;
  };
  return {
    async receipt(chainId, hash) {
      try {
        const r = await client(chainId).getTransactionReceipt({ hash });
        return { status: r.status, logs: r.logs };
      } catch {
        return null;
      }
    },
  };
}

export class BillingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingError';
  }
}

/**
 * USDC (micro-USD) sent to `treasury` in a receipt's logs, counting only transfers from
 * `from`, so nobody can claim a payment someone else made.
 */
export function usdcPaidTo(
  chainId: number,
  receipt: ReceiptView,
  treasury: string,
  from: string,
): bigint {
  const cfg = PLAN_PAYMENT_CHAINS[chainId];
  if (!cfg) return 0n;
  const to = getAddress(treasury);
  const payer = getAddress(from);
  let sum = 0n;
  for (const ev of parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs })) {
    if (getAddress(ev.address) !== cfg.usdc) continue;
    if (getAddress(ev.args.to) === to && getAddress(ev.args.from) === payer) sum += ev.args.value;
  }
  return sum;
}

export async function recordPlanPayment(
  prisma: PrismaClient,
  reader: PlanPaymentReader,
  input: {
    projectId: string;
    userId: string;
    chainId: number;
    txHash: string;
    treasury: string;
    /** The signed-in wallet: only USDC sent from it counts. */
    payer: string;
    now?: Date;
  },
): Promise<{ months: number; paidUntil: Date; amountMicros: bigint }> {
  const now = input.now ?? new Date();
  if (!PLAN_PAYMENT_CHAINS[input.chainId]) throw new BillingError('Pay on Base or Arbitrum.');
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.txHash))
    throw new BillingError('That is not a transaction hash.');
  const hash = input.txHash.toLowerCase() as `0x${string}`;
  if (await prisma.planPayment.findUnique({ where: { txHash: hash } })) {
    throw new BillingError('This payment was already credited.');
  }
  const receipt = await reader.receipt(input.chainId, hash);
  if (!receipt)
    throw new BillingError('Transaction not found yet. Wait a few seconds and try again.');
  if (receipt.status !== 'success') throw new BillingError('That transaction failed on chain.');
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.payer)) {
    throw new BillingError('Sign in with the wallet that paid.');
  }
  const amount = usdcPaidTo(input.chainId, receipt, input.treasury, input.payer);
  if (amount === 0n) {
    throw new BillingError(
      `No USDC went from your connected wallet to the ${BRAND} address in that transaction.`,
    );
  }

  return prisma.$transaction(async (tx) => {
    // Row lock: two payments at once must not both extend from the same end date.
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${input.projectId} FOR UPDATE`;
    if (await tx.planPayment.findUnique({ where: { txHash: hash } })) {
      throw new BillingError('This payment was already credited.');
    }
    const project = await tx.project.findUniqueOrThrow({
      where: { id: input.projectId },
      select: { planUntil: true },
    });
    const ext = proExtension(amount, project.planUntil, now);
    if (!ext) throw new BillingError('That amount is less than one month of Pro.');
    await tx.planPayment.create({
      data: {
        projectId: input.projectId,
        userId: input.userId,
        chainId: input.chainId,
        txHash: hash,
        payer: getAddress(input.payer),
        amountMicros: amount,
        months: ext.months,
        paidUntil: ext.paidUntil,
      },
    });
    await tx.project.update({
      where: { id: input.projectId },
      data: { plan: 'PRO', planUntil: ext.paidUntil },
    });
    await tx.auditEvent.create({
      data: {
        projectId: input.projectId,
        actor: input.userId,
        action: 'plan.paid',
        data: {
          chainId: input.chainId,
          txHash: hash,
          months: ext.months,
          amountMicros: amount.toString(),
        },
      },
    });
    return { ...ext, amountMicros: amount };
  });
}
