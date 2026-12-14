/**
 * The MCP tools. Each one is a thin call to the AetherPay API: every rule is enforced by the
 * server, so a confused or manipulated model cannot get around a vault. The guarantee tools
 * (guarantee_lookup, reliability_score, claim_status, claim_payout) need no key, so any agent
 * can check a seller's bond before paying and collect a payout after a broken promise.
 */
import { BRAND } from './brand.js';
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
  /** MCP tool annotations (hints for clients, e.g. read-only tools need no confirmation). */
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  run: (args: Record<string, unknown>) => Promise<ToolResult>;
}

const vaultId = z.string().min(1).max(64).describe('Vault id from vaults_list');
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .describe('Buyer wallet address (0x…)');

function ok(data: unknown, summary?: string): ToolResult {
  const text = JSON.stringify(data, null, 2);
  return { content: [{ type: 'text', text: summary ? `${summary}\n\n${text}` : text }] };
}

function errorResult(err: unknown): ToolResult {
  const msg =
    err instanceof ApiError
      ? `${BRAND} API error ${String(err.status)} ${err.code}: ${err.message}`
      : `${BRAND} request failed: ${err instanceof Error ? err.message : String(err)}`;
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
    description: `Fetches an https URL. If it answers 402 Payment Required, ${BRAND} checks the payment against this agent's policies and sealed spending vault on the server, then signs it with the agent wallet and retries. Returns the response and the payment receipt. Refused payments are not signed.`,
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
      title: 'List spend vaults',
      description:
        "This agent's spend vaults: payment limits sealed for a fixed time, which nobody can loosen until the seal ends. Shows each vault's phase: draft, sealed or ended.",
      input: {},
      run: wrap(async () => ok(await client.get('/v1/agent/vaults'))),
    },
    {
      name: 'vault_status',
      title: 'Vault status',
      description: 'A spend vault in detail: its sealed rules, phase and when the seal ends.',
      input: { vaultId },
      run: wrap(async (a) =>
        ok(await client.get(`/v1/agent/vaults/${encodeURIComponent(String(a.vaultId))}`)),
      ),
    },
    ...(payer ? [payTool(payer)] : []),
  ];
}

/** A bonded guarantee as GET /v1/guarantees returns it. */
export interface GuaranteeView {
  id: string;
  name: string;
  endpointUrl: string;
  method: string;
  status: string;
  bonded: boolean;
  bondUsd: string;
  minBondUsd: string;
  provider: { name: string };
  terms: {
    uptimePct: string;
    p95LatencyMs: number;
    maxErrorRatePct: string;
    maxSchemaFailPct: string;
    payoutMultiple: number;
    epochCapUsd: string;
    epochSeconds: number;
  };
  score30d: {
    uptimePct: string | null;
    p95LatencyMs: number | null;
    errorRatePct: string | null;
    epochs: number;
    breachedEpochs: number;
    paidOutUsd: string;
  } | null;
  reliabilityUrl: string;
}

interface PayoutsView {
  buyer: string;
  claimableUsd: string;
  pendingUsd: string;
  payouts: {
    guaranteeId: string;
    epoch: number;
    amountUsd: string;
    state: string;
    claimable: boolean;
    claimedTx: string | null;
  }[];
}

function guaranteeLine(g: GuaranteeView): string {
  const s = g.score30d;
  const score = s
    ? `30 days: ${s.uptimePct ?? '?'}% up, p95 ${s.p95LatencyMs === null ? '?' : String(s.p95LatencyMs)} ms, ${String(s.breachedEpochs)}/${String(s.epochs)} epochs broken, $${s.paidOutUsd} paid out`
    : 'no history yet';
  return `${g.name} (${g.method} ${g.endpointUrl}): ${
    g.bonded ? `bonded $${g.bondUsd}` : `NOT bonded (holds $${g.bondUsd}, floor $${g.minBondUsd})`
  }; promises ${g.terms.uptimePct}% uptime, p95 under ${String(g.terms.p95LatencyMs)} ms, errors under ${g.terms.maxErrorRatePct}%; pays ${String(g.terms.payoutMultiple)}x spend in broken periods, up to $${g.terms.epochCapUsd} per epoch. ${score}.`;
}

/** Bonded-guarantee tools: no key needed. */
export function buildGuaranteeTools(client: AetherPayClient): ToolDef[] {
  return [
    {
      name: 'guarantee_lookup',
      title: 'Check a seller before paying',
      description: `Looks up the bonded guarantee behind an x402 API URL (or by id): the USDC bond backing it, the promised uptime, 95th-percentile response time and error rate, and the payout if a promise breaks. Call it before paying an unfamiliar seller. A seller with no guarantee, or one marked NOT bonded, has nothing backing its promises.`,
      input: {
        url: z.url().max(2000).optional().describe('The API URL you are about to pay'),
        id: z.string().min(1).max(64).optional().describe('Guarantee id'),
      },
      run: wrap(async (a) => {
        if (typeof a.id === 'string') {
          const g = await client.get<GuaranteeView>(`/v1/guarantees/${encodeURIComponent(a.id)}`);
          return ok(g, guaranteeLine(g));
        }
        if (typeof a.url !== 'string') throw new Error('Give url or id');
        const r = await client.get<{ guarantees: GuaranteeView[] }>(
          `/v1/guarantees?url=${encodeURIComponent(a.url)}`,
        );
        if (r.guarantees.length === 0) {
          return ok(r, 'No bonded guarantee covers this URL. Nothing refunds a failed call.');
        }
        return ok(r, r.guarantees.map(guaranteeLine).join('\n'));
      }),
    },
    {
      name: 'reliability_score',
      title: 'Measured reliability',
      description:
        "A guarantee's measured record per epoch over a range (7d, 30d or 90d): down minutes, 95th-percentile response time, error rate, which promises broke and what buyers were paid. Measured by monitors in several regions; a minute counts as down only when two thirds of regions saw it fail.",
      input: {
        id: z.string().min(1).max(64).describe('Guarantee id from guarantee_lookup'),
        range: z.enum(['7d', '30d', '90d']).default('30d'),
      },
      run: wrap(async (a) => {
        const range = typeof a.range === 'string' ? a.range : '30d';
        const r = await client.get<{
          summary: GuaranteeView['score30d'];
          epochs: unknown[];
        }>(`/v1/guarantees/${encodeURIComponent(String(a.id))}/reliability?range=${range}`);
        const s = r.summary;
        return ok(
          r,
          s
            ? `${range}: ${s.uptimePct ?? '?'}% up, p95 ${s.p95LatencyMs === null ? '?' : String(s.p95LatencyMs)} ms, errors ${s.errorRatePct ?? '?'}%, ${String(s.breachedEpochs)} of ${String(s.epochs)} epochs broke a promise, $${s.paidOutUsd} paid to buyers.`
            : `No measured epochs in ${range}.`,
        );
      }),
    },
    {
      name: 'claim_status',
      title: 'Payouts owed to a wallet',
      description:
        'Payouts a buyer wallet is owed from broken guarantees: claimable now (the 24-hour challenge window passed), still in the challenge window or held by a dispute, and already claimed. Payouts stay claimable for 90 days.',
      input: { buyer: address },
      run: wrap(async (a) => {
        const r = await client.get<PayoutsView>(`/v1/payouts/${String(a.buyer)}`);
        return ok(
          r,
          `$${r.claimableUsd} claimable now, $${r.pendingUsd} waiting for the challenge window or a dispute.`,
        );
      }),
    },
    {
      name: 'claim_payout',
      title: 'Claim payouts',
      description:
        "Gets everything a buyer needs to claim its payouts on Base: one Settlement.claim transaction per payout, with the Merkle proof, for the buyer's own wallet to send. With relay: true the protocol's relayer sends them instead and pays the gas; the USDC goes to the buyer wallet either way.",
      input: {
        buyer: address,
        relay: z.boolean().default(false).describe('Let the relayer send the claims'),
      },
      run: wrap(async (a) => {
        const r = await client.postReadOnly<{
          claims: unknown[];
          totalUsd: string;
          relayed: boolean;
        }>(`/v1/payouts/${String(a.buyer)}/claim`, { relay: a.relay === true });
        return ok(
          r,
          r.claims.length === 0
            ? 'Nothing to claim right now.'
            : r.relayed
              ? `The relayer will claim $${r.totalUsd} to ${String(a.buyer)}.`
              : `Send these ${String(r.claims.length)} transaction(s) from any wallet to pay $${r.totalUsd} to ${String(a.buyer)}.`,
        );
      }),
    },
  ];
}

interface ServiceView {
  name: string;
  live: boolean;
  guarantee?: { bonded: boolean; bondUsd: string; uptimePct: string } | null;
  endpoints: { url: string; method: string; prices: { usd: string; networkName: string }[] }[];
}

/** Tools that need no API key: payable x402 services and the guarantee tools. */
export function buildPublicTools(client: AetherPayClient): ToolDef[] {
  return [
    {
      name: 'x402_services',
      title: 'Payable x402 services',
      description: `Real pay-per-call (x402) APIs a ${BRAND} agent can pay for in USDC through its policies, read from each provider's own manifest: URL, method, price per network, and the bond behind it when the seller posted one. Check a seller with guarantee_lookup, then pay with the \`pay\` tool (local server with a wallet key) or the agent SDK.`,
      input: {},
      run: wrap(async () => {
        const list = await client.get<{ services: ServiceView[] }>('/v1/public/services');
        const lines = list.services.map(
          (s) =>
            `${s.name}${s.live ? '' : ' (not live)'}${
              s.guarantee?.bonded
                ? ` [bonded $${s.guarantee.bondUsd}, ${s.guarantee.uptimePct}% uptime promised]`
                : ''
            }: ${s.endpoints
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
    ...buildGuaranteeTools(client),
  ];
}
