/**
 * The MCP tools. Each one is a thin call to the AetherPay agent API: every rule is
 * enforced by the server, so a confused or manipulated model cannot get around a vault.
 */
import { z } from 'zod';
import { ApiError, type AetherPayClient } from './client.js';

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  run: (args: Record<string, unknown>) => Promise<ToolResult>;
}

const symbol = z
  .string()
  .regex(/^[A-Za-z0-9.]{1,12}$/)
  .describe('Market symbol, e.g. NVDA, TSLA, BTC, ETH');
const vaultId = z.string().min(1).max(64).describe('Vault id from vaults_list');
const amountUsd = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,6})?$/)
  .describe('USD amount as a decimal string, e.g. "25" or "12.50"');

function ok(data: unknown, summary?: string): ToolResult {
  const text = JSON.stringify(data, null, 2);
  return { content: [{ type: 'text', text: summary ? `${summary}\n\n${text}` : text }] };
}

function errorResult(err: unknown): ToolResult {
  const msg =
    err instanceof ApiError
      ? `AetherPay API error ${String(err.status)} ${err.code}: ${err.message}`
      : `AetherPay request failed: ${err instanceof Error ? err.message : String(err)}`;
  return { content: [{ type: 'text', text: msg }], isError: true };
}

const wrap =
  (fn: (args: Record<string, unknown>) => Promise<ToolResult>) =>
  async (args: Record<string, unknown>): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (err) {
      return errorResult(err);
    }
  };

interface OrderView {
  status: string;
  mode?: string;
  orderId?: string;
  live?: { wallet: string; transactions: unknown[]; expiresAt: string };
  wouldFill?: boolean;
  code?: string;
  reason?: string;
  fill?: { usd: string; shares: string; priceUsd: string; realizedUsd?: string };
}

function orderSummary(o: OrderView): string {
  if (o.status === 'preview') {
    return o.wouldFill
      ? 'Preview: this order would fill.'
      : `Preview: refused (${o.code ?? ''}): ${o.reason ?? ''}`;
  }
  if (o.status === 'awaiting_signature' && o.live) {
    return `LIVE swap ready: sign and send the ${String(o.live.transactions.length)} transaction(s) in "live.transactions" in order from ${o.live.wallet} on Arbitrum One before ${o.live.expiresAt}, then call order_confirm with orderId ${o.orderId ?? ''} and the swap's tx hash. Nothing is filled until it is confirmed on chain.`;
  }
  if (o.status === 'expired')
    return 'Expired: the swap was not sent before its deadline. Nothing was filled.';
  if (o.status === 'filled' && o.fill) {
    return `Filled: ${o.fill.shares} at $${o.fill.priceUsd} for $${o.fill.usd}${
      o.fill.realizedUsd ? `, realized ${o.fill.realizedUsd}` : ''
    }. (${o.mode === 'live' ? 'Real swap, verified on chain' : 'Paper trade'}.)`;
  }
  if (o.status === 'halted')
    return `Halted: ${o.reason ?? ''}. No more buys this session; selling stays open.`;
  return `Refused (${o.code ?? ''}): ${o.reason ?? ''}. Do not retry with a workaround; the vault rules are sealed.`;
}

export function buildTools(client: AetherPayClient): ToolDef[] {
  const order = (preview: boolean) =>
    wrap(async (a) => {
      const body = {
        side: a.side,
        symbol: String(a.symbol).toUpperCase(),
        ...(a.amountUsd === undefined ? {} : { amountUsd: a.amountUsd }),
        ...(a.all === true ? { all: true } : {}),
      };
      const path = `/v1/agent/vaults/${encodeURIComponent(String(a.vaultId))}/orders`;
      const r = preview
        ? await client.postReadOnly<OrderView>(`${path}/preview`, body)
        : await client.post<OrderView>(path, body);
      return ok(r, orderSummary(r));
    });
  const orderInput = {
    vaultId,
    side: z.enum(['buy', 'sell']),
    symbol,
    amountUsd: amountUsd.optional(),
    all: z.boolean().optional().describe('Sell the whole position (sell only)'),
  };

  return [
    {
      name: 'budget',
      title: 'Budget and policies',
      description:
        "This agent's spending policies, what it has spent, and its tightest remaining budget.",
      input: {},
      run: wrap(async () => ok(await client.get('/v1/agent/me'))),
    },
    {
      name: 'vaults_list',
      title: 'List vaults',
      description:
        "This agent's vaults: spending vaults (sealed payment limits) and trading vaults (sealed risk limits; PAPER money, or LIVE swaps signed by the agent's own wallet). Shows each vault's phase: draft, sealed or ended.",
      input: {},
      run: wrap(async () => ok(await client.get('/v1/agent/vaults'))),
    },
    {
      name: 'vault_status',
      title: 'Vault status',
      description:
        'A vault in detail. For a trading vault: cash, positions at live prices, session P&L, how much of the loss limit is used, whether buying is halted, and recent orders.',
      input: { vaultId },
      run: wrap(async (a) =>
        ok(await client.get(`/v1/agent/vaults/${encodeURIComponent(String(a.vaultId))}`)),
      ),
    },
    {
      name: 'markets_list',
      title: 'List markets',
      description: 'Tradable markets: Robinhood stock tokens (stock) and major coins (crypto).',
      input: {},
      run: wrap(async () => ok(await client.get('/v1/agent/markets'))),
    },
    {
      name: 'market_quote',
      title: 'Quote',
      description:
        'Latest Chainlink price for a market, with when it last updated. Stock prices pause outside US market hours.',
      input: { symbol },
      run: wrap(async (a) =>
        ok(
          await client.get(
            `/v1/agent/markets/${encodeURIComponent(String(a.symbol).toUpperCase())}/quote`,
          ),
        ),
      ),
    },
    {
      name: 'order_preview',
      title: 'Preview an order',
      description:
        'Runs an order through the vault rules without placing it. Returns whether it would fill and every rule check.',
      input: orderInput,
      run: order(true),
    },
    {
      name: 'order_place',
      title: 'Place an order',
      description:
        'Places an order in a sealed trading vault. Buys take amountUsd; sells take amountUsd or all: true. PAPER vaults fill at once. LIVE vaults answer status "awaiting_signature" with Uniswap transactions for the vault wallet to sign; then call order_confirm. Refused orders are recorded with the rule that stopped them.',
      input: orderInput,
      run: order(false),
    },
    {
      name: 'order_confirm',
      title: 'Confirm a LIVE swap',
      description:
        "LIVE vaults only: after sending an order's transactions, report the swap transaction's hash. AetherPay checks on chain that the vault wallet sent exactly that swap and it succeeded, then records the fill from the real token transfers.",
      input: {
        vaultId,
        orderId: z.string().min(1).max(64).describe('orderId from order_place'),
        txHash: z
          .string()
          .regex(/^0x[0-9a-fA-F]{64}$/)
          .describe('Hash of the swap transaction (the last one in live.transactions)'),
      },
      run: wrap(async (a) => {
        const r = await client.postReadOnly<OrderView>(
          `/v1/agent/vaults/${encodeURIComponent(String(a.vaultId))}/orders/${encodeURIComponent(String(a.orderId))}/confirm`,
          { txHash: a.txHash },
        );
        return ok(r, orderSummary(r));
      }),
    },
    {
      name: 'orders_pending',
      title: 'LIVE swaps waiting for a signature',
      description:
        'LIVE vaults only: swaps waiting for the vault wallet to sign, including ones the trading bot placed, with their transactions and deadlines.',
      input: { vaultId },
      run: wrap(async (a) =>
        ok(
          await client.get(
            `/v1/agent/vaults/${encodeURIComponent(String(a.vaultId))}/orders/pending`,
          ),
        ),
      ),
    },
  ];
}
