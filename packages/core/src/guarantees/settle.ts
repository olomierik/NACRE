/**
 * The epoch computation every party can repeat from the same inputs: the aggregator to close
 * an epoch, and each monitor before it signs the root (GET /v1/monitor/epochs/:id/:epoch
 * serves the inputs). Same inputs, same Merkle root.
 */
import {
  aggregateEpoch,
  type EpochOutcome,
  type ProbeSample,
  type ReceiptSample,
} from './aggregate.js';
import { buildPayoutTree } from './merkle.js';
import { computePayouts } from './payouts.js';
import type { GuaranteeTerms } from './terms.js';
import { parseUsd } from '../money.js';

/** Everything an epoch result is computed from. */
export interface EpochInputs {
  guaranteeId: string;
  onchainId: string;
  epoch: number;
  terms: GuaranteeTerms;
  activeRegions: number;
  priorMonthDownMinutes: number;
  maintenance: { start: number; end: number }[];
  probes: ProbeSample[];
  receipts: (Omit<ReceiptSample, 'amountMicros'> & { amountMicros: string })[];
}

export interface ComputedEpoch {
  outcome: EpochOutcome;
  payouts: Map<string, bigint>;
  tree: ReturnType<typeof buildPayoutTree>;
}

/** The pure computation every monitor can repeat: aggregation, payouts, Merkle tree. */
export function computeEpoch(inputs: EpochInputs): ComputedEpoch {
  const outcome = aggregateEpoch({
    epoch: inputs.epoch,
    terms: inputs.terms,
    activeRegions: inputs.activeRegions,
    probes: inputs.probes,
    receipts: inputs.receipts.map((r) => ({ ...r, amountMicros: BigInt(r.amountMicros) })),
    maintenance: inputs.maintenance,
    priorMonthDownMinutes: inputs.priorMonthDownMinutes,
  });
  const payouts = outcome.breached
    ? computePayouts(
        outcome.breachedSpend,
        inputs.terms.payoutMultiple,
        parseUsd(inputs.terms.epochCapUsd),
      )
    : new Map<string, bigint>();
  return {
    outcome,
    payouts,
    tree: buildPayoutTree(BigInt(inputs.onchainId), inputs.epoch, payouts),
  };
}
