import type { Candidate } from '@nacre/router';
import type { ChatCompletionRequest, Usage } from '@nacre/shared';
import type { Env } from '../config/env.js';
import type { Db } from '../lib/db.js';
import { byokPlatformFeeMicros, minerEarningMicros, type PlanName } from '../lib/fees.js';
import { microsToUsd, tokenCostMicros } from '../lib/money.js';
import type { RedisClient } from '../lib/redis.js';
import type { LoadedCatalog } from '../modules/inference/catalog.js';
import type { Holds } from './holds.js';
import { appendLedger } from './ledger.js';

/** Rough token count from text length; used only for holds and when usage is missing. */
export const estimateTokens = (chars: number, charsPerToken = 4) =>
  Math.ceil(chars / charsPerToken);

/**
 * Upper-bound cost of a request across the providers it may try, used for the balance hold.
 * Prompt tokens are over-estimated (3 chars/token); output assumes the full max_tokens
 * (or the model's limit when the client didn't set one).
 */
export function estimateHoldMicros(
  body: ChatCompletionRequest,
  candidates: Candidate[],
  catalog: LoadedCatalog,
  plan: PlanName,
  env: Env,
): bigint {
  const promptTokens = estimateTokens(
    JSON.stringify({ m: body.messages, t: body.tools ?? null }).length,
    3,
  );
  let max = 0n;
  for (const c of candidates) {
    const price = catalog.prices.get(c.model.id);
    if (!price) continue;
    const maxOut = body.max_completion_tokens ?? body.max_tokens ?? c.model.maxOutputTokens;
    const value =
      tokenCostMicros(promptTokens, price.inMicrosPer1M) +
      tokenCostMicros(maxOut, price.outMicrosPer1M);
    const charge = c.credential === 'byok' ? byokPlatformFeeMicros(value, plan, env) : value;
    if (charge > max) max = charge;
  }
  return max;
}

export interface Charges {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  usageEstimated: boolean;
  equivalentValueMicros: bigint;
  priceMicros: bigint;
  costMicros: bigint;
  platformFeeMicros: bigint;
}

/** Turn usage into money. Platform: list price vs provider cost. BYOK: platform fee only. */
export function computeCharges(
  candidate: Candidate,
  catalog: LoadedCatalog,
  usage: Usage | null | undefined,
  estimate: { promptChars: number; outputChars: number },
  plan: PlanName,
  env: Env,
): Charges {
  const usageEstimated = !usage;
  const inputTokens = usage?.prompt_tokens ?? estimateTokens(estimate.promptChars);
  const outputTokens = usage?.completion_tokens ?? estimateTokens(estimate.outputChars);
  const price = catalog.prices.get(candidate.model.id);
  const equivalentValueMicros = price
    ? tokenCostMicros(inputTokens, price.inMicrosPer1M) +
      tokenCostMicros(outputTokens, price.outMicrosPer1M)
    : 0n;
  const byok = candidate.credential === 'byok';
  const platformFeeMicros = byok ? byokPlatformFeeMicros(equivalentValueMicros, plan, env) : 0n;
  const miner = candidate.provider.kind === 'miner';
  if (miner && !byok) {
    // GPU marketplace (M18): the developer pays the listing's price, which the catalogue
    // puts on the route, never more than the model's list price (that is what was held).
    // The owner earns it minus the network fee and the marketplace commission; that
    // earning is our cost.
    const listed =
      tokenCostMicros(inputTokens, candidate.route.costInMicrosPer1M) +
      tokenCostMicros(outputTokens, candidate.route.costOutMicrosPer1M);
    const priceMicros = listed < equivalentValueMicros ? listed : equivalentValueMicros;
    return {
      inputTokens,
      outputTokens,
      cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
      usageEstimated,
      equivalentValueMicros,
      priceMicros,
      costMicros: minerEarningMicros(
        priceMicros,
        env.MINER_NETWORK_FEE_BPS + env.MARKETPLACE_COMMISSION_BPS,
      ),
      platformFeeMicros,
    };
  }
  return {
    inputTokens,
    outputTokens,
    cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    usageEstimated,
    equivalentValueMicros,
    priceMicros: byok ? platformFeeMicros : equivalentValueMicros,
    costMicros: byok
      ? 0n
      : tokenCostMicros(inputTokens, candidate.route.costInMicrosPer1M) +
        tokenCostMicros(outputTokens, candidate.route.costOutMicrosPer1M),
    platformFeeMicros,
  };
}

export interface UsageRecord {
  requestId: string;
  accountId: string;
  apiKeyId: string | null;
  candidate: Candidate | null;
  /** The miner that served the request, when it was a miner endpoint: credited its cost. */
  minerId?: string | null;
  modelSlug: string;
  charges: Charges | null;
  status: 'success' | 'error' | 'client_closed';
  errorCode?: string | null;
  latencyMs?: number;
  ttftMs?: number;
  stream: boolean;
}

/**
 * Persist the request's UsageEvent and its ledger debit in one transaction (both keyed by
 * request id, so a retry can't double-charge), then settle the balance hold.
 */
export async function recordUsage(
  deps: { db: Db; holds: Holds },
  r: UsageRecord,
  holdPlaced: boolean,
): Promise<void> {
  const charged = r.charges?.priceMicros ?? 0n;
  const byok = r.candidate?.credential === 'byok';
  await deps.db.$transaction(async (tx) => {
    const exists = await tx.usageEvent.findUnique({
      where: { requestId: r.requestId },
      select: { id: true },
    });
    if (exists) return;
    await tx.usageEvent.create({
      data: {
        requestId: r.requestId,
        accountId: r.accountId,
        apiKeyId: r.apiKeyId,
        modelId: r.candidate?.model.id ?? null,
        modelSlug: r.modelSlug,
        providerId: r.candidate?.provider.id ?? null,
        credentialSource: byok ? 'byok' : 'platform',
        inputTokens: r.charges?.inputTokens ?? 0,
        outputTokens: r.charges?.outputTokens ?? 0,
        cachedTokens: r.charges?.cachedTokens ?? 0,
        usageEstimated: r.charges?.usageEstimated ?? false,
        priceMicros: charged,
        costMicros: r.charges?.costMicros ?? 0n,
        platformFeeMicros: r.charges?.platformFeeMicros ?? 0n,
        latencyMs: r.latencyMs ?? null,
        ttftMs: r.ttftMs ?? null,
        stream: r.stream,
        status: r.status,
        errorCode: r.errorCode ?? null,
      },
    });
    if (charged > 0n) {
      await appendLedger(tx, {
        idempotencyKey: `${byok ? 'fee' : 'usage'}:${r.requestId}`,
        accountId: r.accountId,
        type: byok ? 'platform_fee' : 'usage',
        amountMicros: -charged,
        refId: r.requestId,
        description: `${r.modelSlug}${byok ? ' (BYOK platform fee)' : ''}`,
      });
    }
    const earning = r.charges?.costMicros ?? 0n;
    if (r.minerId && !byok && earning > 0n) {
      await appendLedger(tx, {
        idempotencyKey: `miner_earning:${r.requestId}`,
        minerId: r.minerId,
        type: 'miner_earning',
        amountMicros: earning,
        refId: r.requestId,
        description: r.modelSlug,
      });
    }
  });
  if (holdPlaced) await deps.holds.settle(r.accountId, r.requestId, charged);
}

/** Monthly BYOK request quota per plan (0 = unlimited). `ok: false` when exhausted. */
export async function takeByokQuota(
  redis: RedisClient,
  accountId: string,
  plan: PlanName,
  env: Env,
): Promise<{ ok: boolean; limit: number; key: string }> {
  const limit =
    plan === 'team'
      ? env.BYOK_MONTHLY_REQUESTS_TEAM
      : plan === 'pro'
        ? env.BYOK_MONTHLY_REQUESTS_PRO
        : env.BYOK_MONTHLY_REQUESTS_FREE;
  const month = new Date().toISOString().slice(0, 7);
  const key = `quota:byok:${accountId}:${month}`;
  if (limit === 0) return { ok: true, limit, key };
  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, 40 * 24 * 3600);
  if (used > limit) {
    await redis.decr(key);
    return { ok: false, limit, key };
  }
  return { ok: true, limit, key };
}

/** Return a quota slot taken for a request that never reached a provider successfully. */
export async function returnByokQuota(redis: RedisClient, key: string): Promise<void> {
  await redis.decr(key);
}

export const usd = (micros: bigint) => `$${microsToUsd(micros)}`;
