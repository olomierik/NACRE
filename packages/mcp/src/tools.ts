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
  live?: { chainId?: number; wallet: string; transactions: unknown[]; expiresAt: string };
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
    return `LIVE swap ready: sign and send the ${String(o.live.transactions.length)} transaction(s) in "live.transactions" in order from ${o.live.wallet} on ${o.live.chainId === 4663 ? 'Robinhood Chain (4663)' : 'Arbitrum One (42161)'} before ${o.live.expiresAt}, then call order_confirm with orderId ${o.orderId ?? ''} and the swap's tx hash. Nothing is filled until it is confirmed on chain.`;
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

/** What the `pay` tool needs: the agent SDK's `pay` (x402: 402 -> policy check -> sign -> retry). */
export interface Payer {
  pay(
    url: string,
    init: RequestInit,
  ): Promise<{
    response: Response;
    payment: {
      amount: string;
      amountUsd: string | undefined;
      network: string;
      payTo: string;
      transaction: string | undefined;
      explorerUrl: string | undefined;
    } | null;
  }>;
}

const MAX_BODY = 8_000;

function payTool(payer: Payer): ToolDef {
  return {
    name: 'pay',
    title: 'Fetch a paid resource (x402)',
    description:
      "Fetches an https URL. If it answers 402 Payment Required, AetherPay checks the payment against this agent's policies and sealed spending vault on the server, then signs it with the agent wallet and retries. Returns the response and the payment receipt. Refused payments are not signed.",
    input: {
      url: z.url().max(2000).describe('https URL of the resource'),
      method: z.enum(['GET', 'POST']).default('GET'),
      body: z.string().max(20_000).optional().describe('Request body for POST (sent as-is)'),
      contentType: z.string().max(100).optional().describe('Content-Type for the body'),
    },
    run: wrap(async (a) => {
      const url = String(a.url);
      if (!url.startsWith('https://')) throw new Error('Only https URLs can be paid');
      const method = a.method === 'POST' ? 'POST' : 'GET';
      const init: RequestInit = { method };
      if (method === 'POST' && typeof a.body === 'string') {
        init.body = a.body;
        init.headers = {
          'content-type': typeof a.contentType === 'string' ? a.contentType : 'application/json',
        };
      }
      const { response, payment } = await payer.pay(url, init);
      const text = await response.text();
      const body =
        text.length > MAX_BODY
          ? `${text.slice(0, MAX_BODY)}… (${String(text.length)} chars)`
          : text;
      const summary = payment
        ? `Paid ${payment.amountUsd ? `$${payment.amountUsd}` : payment.amount} on ${payment.network} to ${payment.payTo}${payment.explorerUrl ? ` (${payment.explorerUrl})` : ''}. HTTP ${String(response.status)}.`
        : `No payment needed. HTTP ${String(response.status)}.`;
      return ok({ status: response.status, payment, body }, summary);
    }),
  };
}

export function buildTools(client: AetherPayClient, payer?: Payer): ToolDef[] {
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
    ...(payer ? [payTool(payer)] : []),
  ];
}

interface BoardView {
  markets: { symbol: string; priceE8: string; updatedAt: string }[];
}
interface BacktestView {
  symbol: string;
  results: { strategy: string; returnBps: number }[];
}
interface ServiceView {
  name: string;
  live: boolean;
  endpoints: { url: string; method: string; prices: { usd: string; networkName: string }[] }[];
}

/** Tools that need no API key: live oracle prices, backtests, and payable x402 services. */
export function buildPublicTools(client: AetherPayClient): ToolDef[] {
  return [
    {
      name: 'live_prices',
      title: 'Live oracle prices',
      description:
        'Latest Chainlink prices for the featured stock tokens and coins, read on chain, with when each last updated. Stock prices pause outside US market hours.',
      input: {},
      run: wrap(async () => {
        const b = await client.get<BoardView>('/v1/public/board');
        const line = b.markets
          .slice(0, 20)
          .map((m) => `${m.symbol} ${(Number(m.priceE8) / 1e8).toString()}`)
          .join(', ');
        return ok(b, line ? `Prices (USD): ${line}` : 'No prices right now.');
      }),
    },
    {
      name: 'backtest',
      title: 'Backtest strategies',
      description:
        "Runs every built-in strategy (moving-average cross, breakout, momentum, RSI, Bollinger, buy and hold) on about six months of a market's real Chainlink history, with fees, and ranks them. Past results do not predict future ones; not investment advice.",
      input: {
        symbol,
        feeBps: z.number().int().min(0).max(500).default(10).describe('Fee per trade in bps'),
      },
      run: wrap(async (a) => {
        const sym = String(a.symbol).toUpperCase();
        const fee = typeof a.feeBps === 'number' ? a.feeBps : 10;
        const r = await client.get<BacktestView>(
          `/v1/public/backtest?symbol=${encodeURIComponent(sym)}&feeBps=${String(fee)}`,
        );
        const top = r.results
          .slice(0, 3)
          .map((x) => `${x.strategy} ${(x.returnBps / 100).toFixed(1)}%`)
          .join(', ');
        return ok(
          r,
          `${sym} backtest, best first: ${top}. Past results do not predict future ones.`,
        );
      }),
    },
    {
      name: 'x402_services',
      title: 'Payable x402 services',
      description:
        "Real pay-per-call (x402) APIs an AetherPay agent can pay for in USDC through its policies, read from each provider's own manifest: URL, method and price per network. Pay one with the `pay` tool (local server with a wallet key) or the agent SDK.",
      input: {},
      run: wrap(async () => {
        const list = await client.get<{ services: ServiceView[] }>('/v1/public/services');
        const lines = list.services.map(
          (s) =>
            `${s.name}${s.live ? '' : ' (not live)'}: ${s.endpoints
              .slice(0, 6)
              .map(
                (e) =>
                  `${e.method} ${e.url} from $${e.prices[0]?.usd ?? '?'} on ${e.prices[0]?.networkName ?? '?'}`,
              )
              .join('; ')}`,
        );
        return ok(list, lines.join('\n') || 'No services right now.');
      }),
    },
  ];
}
