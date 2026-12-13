/**
 * One monitor: a key, a region and a loop.
 *
 * Every minute it calls each bonded endpoint's free /bonded/health; every 10 minutes it makes
 * one paid call to the endpoint itself (through an x402-paying fetch, so monitoring spend is
 * real and capped by the payer's policy). Each probe is signed with the monitor's key and
 * reported to the API. Before signing an epoch root it fetches the epoch's inputs, checks that
 * its own probes are in them unchanged, recomputes the result and signs only an identical root.
 */
import {
  checkResponseFormat,
  computeEpoch,
  EPOCH_ROOT_TYPES,
  monitorAuthMessage,
  PAID_PROBE_EVERY_MINUTES,
  PROBE_TIMEOUT_MS,
  probeMessage,
  settlementDomain,
  type EpochInputs,
  type ProbeReport,
  type ResponseSchema,
  type RootToSign,
} from '@aetherpay/core';
import { keccak256, stringToHex, type Hex, type LocalAccount } from 'viem';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface Target {
  guaranteeId: string;
  endpointUrl: string;
  method: string;
  healthUrl: string;
  responseSchema: ResponseSchema | null;
  p95LatencyMs: number;
}

export interface MonitorOptions {
  account: Pick<LocalAccount, 'address' | 'signMessage' | 'signTypedData'>;
  region: string;
  apiUrl: string;
  /** Contracts (for the EpochRoot signature domain). */
  chainId: number;
  settlement: Hex;
  /** Plain fetch, for the API and health checks. */
  fetch?: typeof fetch;
  /** x402-paying fetch for the paid sample; without it, only health checks run. */
  paidFetch?: FetchLike | null;
  now?: () => number;
  log?: (msg: string, data?: unknown) => void;
}

type Sent = Omit<ProbeReport, 'signature'>;

/** Spreads paid probes over the 10-minute cycle so they do not all land on the same minute. */
export function paidProbeDue(guaranteeId: string, minuteStart: number): boolean {
  const offset = Number(
    BigInt(keccak256(stringToHex(guaranteeId))) % BigInt(PAID_PROBE_EVERY_MINUTES),
  );
  return (minuteStart / 60_000 + offset) % PAID_PROBE_EVERY_MINUTES === 0;
}

export class Monitor {
  private readonly f: typeof fetch;
  private readonly now: () => number;
  private readonly log: (msg: string, data?: unknown) => void;
  /** What this monitor reported in the last two days: key `${id}:${kind}:${at}`. */
  private readonly sent = new Map<string, Sent>();

  constructor(private readonly opts: MonitorOptions) {
    this.f = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
  }

  private async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const t = Math.floor(this.now() / 1000);
    const signature = await this.opts.account.signMessage({
      message: monitorAuthMessage(method, path, t),
    });
    const res = await this.f(`${this.opts.apiUrl.replace(/\/+$/, '')}${path}`, {
      method,
      headers: {
        'X-Monitor-Address': this.opts.account.address,
        'X-Monitor-Time': String(t),
        'X-Monitor-Signature': signature,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await res.json()) as T & { error?: { message: string } };
    if (!res.ok)
      throw new Error(json.error?.message ?? `${method} ${path}: HTTP ${String(res.status)}`);
    return json;
  }

  private async timed(
    call: () => Promise<Response>,
  ): Promise<{ status: number; latencyMs: number | null; res: Response | null }> {
    const started = performance.now();
    try {
      const res = await call();
      return { status: res.status, latencyMs: Math.round(performance.now() - started), res };
    } catch {
      return { status: 0, latencyMs: null, res: null };
    }
  }

  async probe(t: Target, kind: 'health' | 'paid', at: number): Promise<Sent> {
    if (kind === 'health') {
      const r = await this.timed(() =>
        this.f(t.healthUrl, {
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          headers: { 'Cache-Control': 'no-cache' },
        }),
      );
      await r.res?.body?.cancel();
      const ok = r.status >= 200 && r.status < 300;
      return {
        guaranteeId: t.guaranteeId,
        kind,
        at,
        status: r.status,
        ok,
        latencyMs: ok ? r.latencyMs : null,
        schemaOk: null,
      };
    }
    const paid = this.opts.paidFetch;
    if (!paid) throw new Error('No paying fetch configured');
    const r = await this.timed(() =>
      paid(t.endpointUrl, { method: t.method, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }),
    );
    const ok = r.status >= 200 && r.status < 300;
    let schemaOk: boolean | null = null;
    if (ok && r.res) {
      const body = await r.res.text().catch(() => '');
      schemaOk = checkResponseFormat(t.responseSchema, body, r.res.headers.get('content-type'));
    } else {
      await r.res?.body?.cancel();
    }
    return {
      guaranteeId: t.guaranteeId,
      kind,
      at,
      status: r.status,
      ok,
      latencyMs: ok ? r.latencyMs : null,
      schemaOk,
    };
  }

  /** Probes every target for the minute starting at `minuteStart` and reports the results. */
  async probeMinute(minuteStart: number): Promise<{ sent: number; accepted: number }> {
    const { targets } = await this.api<{ targets: Target[] }>('GET', '/v1/monitor/targets');
    const jobs: (() => Promise<Sent>)[] = [];
    for (const t of targets) {
      jobs.push(() => this.probe(t, 'health', minuteStart));
      if (this.opts.paidFetch && paidProbeDue(t.guaranteeId, minuteStart)) {
        jobs.push(() => this.probe(t, 'paid', minuteStart));
      }
    }
    const results: Sent[] = [];
    // At most 20 probes in flight.
    for (let i = 0; i < jobs.length; i += 20) {
      results.push(...(await Promise.all(jobs.slice(i, i + 20).map((j) => j()))));
    }
    if (results.length === 0) return { sent: 0, accepted: 0 };
    const probes = await Promise.all(
      results.map(async (p) => ({
        ...p,
        signature: await this.opts.account.signMessage({
          message: probeMessage(this.opts.region, p),
        }),
      })),
    );
    let accepted = 0;
    for (let i = 0; i < probes.length; i += 1000) {
      const r = await this.api<{ accepted: number }>('POST', '/v1/monitor/probes', {
        monitor: this.opts.account.address,
        region: this.opts.region,
        probes: probes.slice(i, i + 1000),
      });
      accepted += r.accepted;
    }
    for (const p of results) this.sent.set(`${p.guaranteeId}:${p.kind}:${String(p.at)}`, p);
    const cutoff = this.now() - 2 * 86_400_000;
    for (const [k, v] of this.sent) if (v.at < cutoff) this.sent.delete(k);
    return { sent: probes.length, accepted };
  }

  /** Why this monitor will not sign the epoch, or null when the inputs reproduce the root. */
  check(root: RootToSign, inputs: EpochInputs): string | null {
    const mine = inputs.probes.filter((p) => p.region === this.opts.region);
    const start = inputs.epoch * inputs.terms.epochSeconds * 1000;
    const end = start + inputs.terms.epochSeconds * 1000;
    for (const s of this.sent.values()) {
      if (s.guaranteeId !== root.onchainId || s.at < start || s.at >= end) continue;
      const got = mine.find((p) => p.kind === s.kind && p.at === s.at);
      if (!got) return `missing our ${s.kind} probe at ${new Date(s.at).toISOString()}`;
      if (got.ok !== s.ok || got.status !== s.status) {
        return `our ${s.kind} probe at ${new Date(s.at).toISOString()} was changed`;
      }
    }
    const { tree, outcome } = computeEpoch(inputs);
    if (tree.root.toLowerCase() !== root.root.toLowerCase())
      return 'root differs from our computation';
    if (tree.total.toString() !== root.total) return 'payout total differs';
    if (outcome.coveredMicros.toString() !== root.coveredVolume) return 'covered volume differs';
    return null;
  }

  /** Checks and signs every root waiting for this monitor. */
  async signRoots(): Promise<{ signed: number; refused: { root: RootToSign; reason: string }[] }> {
    const { roots } = await this.api<{ roots: RootToSign[] }>('GET', '/v1/monitor/roots');
    let signed = 0;
    const refused: { root: RootToSign; reason: string }[] = [];
    for (const root of roots) {
      const inputs = await this.api<EpochInputs>(
        'GET',
        `/v1/monitor/epochs/${root.guaranteeId}/${String(root.epoch)}`,
      );
      const reason = this.check(root, inputs);
      if (reason) {
        refused.push({ root, reason });
        this.log('refusing to sign root', {
          guaranteeId: root.guaranteeId,
          epoch: root.epoch,
          reason,
        });
        continue;
      }
      const signature = await this.opts.account.signTypedData({
        domain: settlementDomain(this.opts.chainId, this.opts.settlement),
        types: EPOCH_ROOT_TYPES,
        primaryType: 'EpochRoot',
        message: {
          guaranteeId: BigInt(root.onchainId),
          epoch: BigInt(root.epoch),
          root: root.root,
          total: BigInt(root.total),
          coveredVolume: BigInt(root.coveredVolume),
        },
      });
      await this.api(
        'POST',
        `/v1/monitor/roots/${root.guaranteeId}/${String(root.epoch)}/signature`,
        {
          signature,
        },
      );
      signed++;
    }
    return { signed, refused };
  }
}
