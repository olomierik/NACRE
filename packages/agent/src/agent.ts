/**
 * AetherPay agent SDK.
 *
 *   const agent = createAgent({ evm: privateKeyToAccount(key), apiKey, apiUrl });
 *   const { response, payment } = await agent.pay('https://api.example.com/data');
 *
 * Flow for each request:
 *   1. Send the request. If the answer is not 402, return it.
 *   2. Pick a payment option the agent can sign, sorted by preferred network then price,
 *      skipping options the local policy refuses.
 *   3. Ask the AetherPay API to authorize it (server-side policy + budget reservation).
 *   4. Sign with the official x402 client and retry with the PAYMENT-SIGNATURE header.
 *   5. Report the settlement (or failure) back to the API.
 *
 * Keys stay in the agent process: the SDK never sends key material anywhere.
 */
import { randomUUID } from 'node:crypto';
import {
  AetherPayError,
  PolicyDeniedError,
  evaluatePolicies,
  explorerTxUrl,
  formatUsd,
  matchNetwork,
  microsToDecimal,
  noopLogger,
  parsePolicy,
  parseUsd,
  rateLimitWindows,
  requirementToMicros,
  type AgentMeResponse,
  type Logger,
  type NamedPolicy,
  type PolicyDecision,
  type PolicyRulesInput,
} from '@aetherpay/core';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  SchemeNetworkClient,
} from '@x402/core/types';
import type { ClientEvmSigner } from '@x402/evm';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { AgentApiClient } from './api-client.js';
import { LocalLedger } from './ledger.js';

export interface SchemeConfig {
  /** CAIP-2 network or wildcard, e.g. `eip155:*` or `solana:*`. */
  network: string;
  client: SchemeNetworkClient;
}

export interface AgentOptions {
  /** EVM signer (a viem `LocalAccount` works as-is). Registers `exact` on `eip155:*`. */
  evm?: ClientEvmSigner;
  /**
   * More schemes, e.g. Solana:
   *   { network: 'solana:*', client: new ExactSvmScheme(signer) }  // from @x402/svm/exact/client
   */
  schemes?: SchemeConfig[];
  /** Agent API key (`ap_ak_...`). Enables server-side policy, budgets and the dashboard. */
  apiKey?: string;
  /** AetherPay API base URL. Defaults to the AETHERPAY_API_URL environment variable. */
  apiUrl?: string;
  /**
   * When the API cannot be reached: `required` (default) refuses to pay (fail closed);
   * `best-effort` pays under the local policy only.
   */
  serverAuthorization?: 'required' | 'best-effort';
  /** Local policy, checked before contacting the API. */
  policy?: PolicyRulesInput;
  /**
   * Hard per-payment cap in USD, independent of any policy (default "1"). Set `false` to
   * disable (only do this when a policy with a per-request limit applies).
   */
  maxPerRequestUsd?: string | false;
  /** Network preference order, e.g. `['eip155:8453', 'eip155:*']`. */
  preferredNetworks?: string[];
  fetch?: typeof fetch;
  logger?: Logger;
  /** Called after every payment attempt that reached signing. */
  onPayment?: (event: PaymentEvent) => void;
  /** Injected clock, for tests. */
  now?: () => number;
}

export interface PaymentReceipt {
  network: string;
  asset: string;
  /** Atomic token amount. */
  amount: string;
  /** USD value, when the asset is a known stablecoin. */
  amountUsd: string | undefined;
  payTo: string;
  payer: string | undefined;
  transaction: string | undefined;
  explorerUrl: string | undefined;
  authorizationId: string | undefined;
}

export interface PaymentEvent {
  status: 'settled' | 'failed' | 'unknown';
  url: string;
  receipt: PaymentReceipt;
  error?: string;
}

export interface PayResult {
  response: Response;
  /** Null when the resource did not ask for payment. */
  payment: PaymentReceipt | null;
}

type FetchInput = string | URL;

export class AetherPayAgent {
  private readonly client: x402Client;
  private readonly http: x402HTTPClient;
  private readonly api: AgentApiClient | undefined;
  private readonly policies: NamedPolicy[];
  private readonly ledger: LocalLedger;
  private readonly fetchImpl: typeof fetch;
  private readonly log: Logger;
  private readonly signable: string[];
  private readonly maxPerRequest: bigint | undefined;

  constructor(private readonly opts: AgentOptions) {
    const schemes: SchemeConfig[] = [...(opts.schemes ?? [])];
    if (opts.evm) schemes.unshift({ network: 'eip155:*', client: new ExactEvmScheme(opts.evm) });
    if (schemes.length === 0) {
      throw new AetherPayError('NO_SIGNER', 'Pass an `evm` signer or at least one scheme');
    }
    this.signable = schemes.map((s) => `${s.client.scheme}|${s.network}`);
    this.client = x402Client.fromConfig({
      schemes: schemes.map((s) => ({
        network: s.network as `${string}:${string}`,
        client: s.client,
      })),
      // AetherPay enforces amounts itself (below); avoid a second, differently-configured cap.
      spendControls: { maxAmountPerPayment: false, allowedAssets: true },
    });
    this.http = new x402HTTPClient(this.client);

    const apiUrl = opts.apiUrl ?? process.env.AETHERPAY_API_URL;
    if (opts.apiKey) {
      if (!apiUrl)
        throw new AetherPayError('NO_API_URL', 'Set apiUrl (or AETHERPAY_API_URL) with apiKey');
      this.api = new AgentApiClient({
        apiUrl,
        apiKey: opts.apiKey,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      });
    }
    this.policies = opts.policy ? [{ name: 'local', rules: parsePolicy(opts.policy) }] : [];
    const cap = opts.maxPerRequestUsd ?? '1';
    this.maxPerRequest = cap === false ? undefined : parseUsd(cap);
    this.ledger = new LocalLedger(opts.now);
    this.fetchImpl = opts.fetch ?? fetch;
    this.log = opts.logger ?? noopLogger;
  }

  /** Drop-in `fetch` that pays when needed. */
  readonly fetch = async (input: FetchInput, init?: RequestInit): Promise<Response> =>
    (await this.pay(input, init)).response;

  /** Fetches a resource, paying for it if it answers 402. */
  async pay(input: FetchInput, init: RequestInit = {}): Promise<PayResult> {
    const url = input.toString();
    if (init.body instanceof ReadableStream) {
      throw new AetherPayError(
        'UNREPLAYABLE_BODY',
        'Request bodies must be replayable (string, ArrayBuffer, FormData...) because paid requests are sent twice',
      );
    }
    const first = await this.fetchImpl(url, init);
    if (first.status !== 402) return { response: first, payment: null };

    const paymentRequired = await this.parsePaymentRequired(first);
    const chosen = this.choose(url, paymentRequired.accepts);
    const amountMicros = requirementToMicros(chosen);
    const receipt: PaymentReceipt = {
      network: chosen.network,
      asset: chosen.asset,
      amount: chosen.amount,
      amountUsd: amountMicros === undefined ? undefined : microsToDecimal(amountMicros),
      payTo: chosen.payTo,
      payer: undefined,
      transaction: undefined,
      explorerUrl: undefined,
      authorizationId: undefined,
    };

    receipt.authorizationId = await this.authorize(
      url,
      init.method ?? 'GET',
      chosen,
      paymentRequired,
    );
    const ledgerId = this.ledger.add(amountMicros ?? 0n);
    const started = Date.now();

    let payload: PaymentPayload;
    try {
      payload = await this.client.createPaymentPayload({ ...paymentRequired, accepts: [chosen] });
    } catch (err) {
      this.ledger.remove(ledgerId);
      await this.complete(receipt.authorizationId, {
        status: 'canceled',
        errorReason: errMsg(err),
      });
      throw new AetherPayError('SIGNING_FAILED', `Could not sign the payment: ${errMsg(err)}`);
    }

    const headers = new Headers(init.headers);
    for (const [k, v] of Object.entries(this.http.encodePaymentSignatureHeader(payload)))
      headers.set(k, v);

    let second: Response;
    try {
      second = await this.fetchImpl(url, { ...init, headers });
    } catch (err) {
      // The signed payment may have reached the server and settled. Keep it counted, and
      // leave the API reservation in place (it stays counted until it expires).
      this.emit({ status: 'unknown', url, receipt, error: errMsg(err) });
      throw new AetherPayError(
        'PAYMENT_OUTCOME_UNKNOWN',
        `Request failed after signing: ${errMsg(err)}`,
        {
          authorizationId: receipt.authorizationId,
        },
      );
    }

    const settle = this.readSettlement(second);
    const latencyMs = Date.now() - started;
    if (settle?.success) {
      receipt.transaction = settle.transaction || undefined;
      receipt.payer = settle.payer;
      receipt.explorerUrl = receipt.transaction
        ? explorerTxUrl(chosen.network, receipt.transaction)
        : undefined;
      await this.complete(receipt.authorizationId, {
        status: 'settled',
        ...(receipt.transaction ? { transaction: receipt.transaction } : {}),
        ...(settle.payer ? { payer: settle.payer } : {}),
        httpStatus: second.status,
        latencyMs,
      });
      this.log.info('payment settled', {
        url,
        amountUsd: receipt.amountUsd,
        tx: receipt.transaction,
      });
      this.emit({ status: 'settled', url, receipt });
      return { response: second, payment: receipt };
    }

    this.ledger.remove(ledgerId);
    const reason =
      settle?.errorReason ??
      (second.status === 402 ? await this.rejectionReason(second) : `HTTP ${second.status}`);
    await this.complete(receipt.authorizationId, {
      status: 'failed',
      errorReason: reason,
      httpStatus: second.status,
      latencyMs,
    });
    this.log.warn('payment not settled', { url, status: second.status, reason });
    this.emit({ status: 'failed', url, receipt, error: reason });
    return { response: second, payment: null };
  }

  /** The agent's status, policies and remaining budget according to the API. */
  async me(): Promise<AgentMeResponse> {
    if (!this.api) throw new AetherPayError('NO_API_KEY', 'me() needs an apiKey');
    return this.api.me();
  }

  // -------------------------------------------------------------------------- internals

  private async parsePaymentRequired(res: Response): Promise<PaymentRequired> {
    let body: unknown;
    try {
      body = await res.clone().json();
    } catch {
      body = undefined;
    }
    try {
      return this.http.getPaymentRequiredResponse((name) => res.headers.get(name), body);
    } catch (err) {
      throw new AetherPayError(
        'BAD_PAYMENT_REQUIRED',
        `Server sent an invalid 402: ${errMsg(err)}`,
      );
    }
  }

  /** Picks the best payable option, or throws with the most relevant reason. */
  private choose(url: string, accepts: PaymentRequirements[]): PaymentRequirements {
    const usage = this.ledger.snapshot(rateLimitWindows(this.policies));
    let firstDenial: PolicyDecision | undefined;
    const ok: Array<{ req: PaymentRequirements; micros: bigint | undefined }> = [];
    for (const req of accepts) {
      if (!this.signable.some((s) => this.canSign(s, req))) continue;
      const micros = requirementToMicros(req);
      if (this.maxPerRequest !== undefined) {
        if (micros === undefined) {
          firstDenial ??= deny(
            'ASSET_NOT_VALUED',
            `Asset ${req.asset} on ${req.network} is not a known USD stablecoin`,
          );
          continue;
        }
        if (micros > this.maxPerRequest) {
          firstDenial ??= deny(
            'PER_REQUEST_LIMIT',
            `Price ${formatUsd(micros)} is above the agent's hard cap of ${formatUsd(this.maxPerRequest)}`,
          );
          continue;
        }
      }
      const decision = evaluatePolicies(
        this.policies,
        { url, network: req.network, asset: req.asset, payTo: req.payTo, amountMicros: micros },
        usage,
      );
      if (!decision.allowed) {
        firstDenial ??= decision;
        continue;
      }
      ok.push({ req, micros });
    }
    if (ok.length === 0) {
      if (firstDenial && !firstDenial.allowed) {
        throw new PolicyDeniedError('local', firstDenial.code, firstDenial.reason);
      }
      throw new AetherPayError(
        'NO_COMPATIBLE_PAYMENT_OPTION',
        `No payment option this agent can sign (offered: ${accepts.map((a) => `${a.scheme}@${a.network}`).join(', ') || 'none'})`,
      );
    }
    const pref = this.opts.preferredNetworks ?? [];
    const rank = (n: string) => {
      const i = pref.findIndex((p) => matchNetwork(p, n));
      return i < 0 ? pref.length : i;
    };
    ok.sort((a, b) => rank(a.req.network) - rank(b.req.network) || cmpMicros(a.micros, b.micros));
    const best = ok[0];
    if (!best) throw new AetherPayError('NO_COMPATIBLE_PAYMENT_OPTION', 'No payment option');
    return best.req;
  }

  private canSign(signable: string, req: PaymentRequirements): boolean {
    const [scheme, network] = signable.split('|');
    return scheme === req.scheme && network !== undefined && matchNetwork(network, req.network);
  }

  private async authorize(
    url: string,
    method: string,
    req: PaymentRequirements,
    paymentRequired: PaymentRequired,
  ): Promise<string | undefined> {
    if (!this.api) return undefined;
    try {
      const res = await this.api.authorize({
        url,
        method: method.toUpperCase(),
        scheme: req.scheme,
        network: req.network,
        asset: req.asset,
        amount: req.amount,
        payTo: req.payTo,
        ...(paymentRequired.resource.description
          ? { description: paymentRequired.resource.description.slice(0, 500) }
          : {}),
        idempotencyKey: randomUUID(),
      });
      if (!res.authorized) throw new PolicyDeniedError('server', res.code, res.reason);
      return res.authorizationId;
    } catch (err) {
      if (err instanceof PolicyDeniedError) throw err;
      if (
        this.opts.serverAuthorization === 'best-effort' &&
        err instanceof AetherPayError &&
        err.code === 'API_UNREACHABLE'
      ) {
        this.log.warn('AetherPay API unreachable; paying under local policy only', {
          error: err.message,
        });
        return undefined;
      }
      throw err;
    }
  }

  private async complete(
    authorizationId: string | undefined,
    body: Parameters<AgentApiClient['complete']>[1],
  ): Promise<void> {
    if (!this.api || !authorizationId) return;
    try {
      await this.api.complete(authorizationId, body);
    } catch (err) {
      // Reporting must not turn a paid response into an error; the reservation stays counted.
      this.log.error('could not report payment outcome', { authorizationId, error: errMsg(err) });
    }
  }

  private readSettlement(res: Response) {
    try {
      return this.http.getPaymentSettleResponse((name) => res.headers.get(name));
    } catch {
      return undefined;
    }
  }

  private async rejectionReason(res: Response): Promise<string> {
    try {
      const pr = await this.parsePaymentRequired(res);
      return pr.error ?? 'payment rejected';
    } catch {
      return 'payment rejected';
    }
  }

  private emit(event: PaymentEvent): void {
    try {
      this.opts.onPayment?.(event);
    } catch (err) {
      this.log.error('onPayment hook threw', { error: errMsg(err) });
    }
  }
}

export function createAgent(opts: AgentOptions): AetherPayAgent {
  return new AetherPayAgent(opts);
}

function deny(code: string, reason: string): PolicyDecision {
  return { allowed: false, code: code as never, reason, policy: 'agent' };
}

function cmpMicros(a: bigint | undefined, b: bigint | undefined): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
