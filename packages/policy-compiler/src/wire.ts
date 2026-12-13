/**
 * The schema the LLM fills in. Deliberately flat and simple so every provider's
 * structured-output mode accepts it: every key is required, absent values are `null`,
 * no regex/min/max (those are enforced afterwards by the real policy schema).
 */
import { z } from 'zod';

const nullableString = z.string().nullable();
const list = z.array(z.string()).nullable();

const lists = z.strictObject({
  domains: list,
  networks: list,
  assets: list,
  payTo: list,
});

export const wirePolicySchema = z.strictObject({
  limits: z.strictObject({
    perRequest: nullableString,
    hourly: nullableString,
    daily: nullableString,
    weekly: nullableString,
    monthly: nullableString,
    total: nullableString,
  }),
  rateLimit: z
    .strictObject({ maxRequests: z.number().int(), windowSeconds: z.number().int() })
    .nullable(),
  allow: lists,
  deny: lists,
  schedule: z
    .strictObject({
      timezone: z.string(),
      days: z.array(z.number().int()).nullable(),
      startHour: z.number().int().nullable(),
      endHour: z.number().int().nullable(),
    })
    .nullable(),
  testnetOnly: z.boolean().nullable(),
  requireBond: z
    .strictObject({ minBondUsd: nullableString, minUptimePct: z.number().nullable() })
    .nullable(),
  /** One short sentence per rule, in plain English, saying what was understood. */
  explanation: z.array(z.string()),
  /** Parts of the request that cannot be expressed as a policy rule. */
  unsupported: z.array(z.string()),
});

export type WirePolicy = z.output<typeof wirePolicySchema>;

/** JSON Schema for providers' structured-output modes. */
export const wirePolicyJsonSchema = z.toJSONSchema(wirePolicySchema, {
  target: 'draft-7',
}) as Record<string, unknown>;
