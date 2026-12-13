/**
 * The AetherPay spending policy: a small, declarative, JSON-serializable rule set.
 *
 * Policies are enforced by the same pure engine (`evaluatePolicies`) in three places:
 * the agent SDK (fast local pre-check), the AetherPay API (authoritative, before the
 * agent signs), and the dashboard (previewing compiled natural-language policies).
 */
import { z } from 'zod';
import { isCaip2Pattern } from '../chains.js';

/** USD amount as a decimal string with up to 6 decimals, e.g. `"0.05"`. */
export const usdAmountSchema = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, 'USD amount: digits with up to 6 decimals, e.g. "0.05"');

// Hostname or `*.` wildcard (subdomains only). Lowercase, no scheme, port or path.
const domainPatternSchema = z
  .string()
  .transform((s) => s.trim().toLowerCase().replace(/\.$/, ''))
  .pipe(
    z
      .string()
      .regex(
        /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/,
        'domain like "api.example.com" or "*.example.com" (no scheme or path)',
      ),
  );

const networkPatternSchema = z
  .string()
  .refine(isCaip2Pattern, 'CAIP-2 network id such as "eip155:8453" or "eip155:*"');

// "USDC" (resolved per network) or a token address / mint.
const assetSchema = z.string().min(2).max(64);
const addressSchema = z.string().min(20).max(64);

const listSchema = z
  .object({
    domains: z.array(domainPatternSchema).max(200).optional(),
    networks: z.array(networkPatternSchema).max(50).optional(),
    assets: z.array(assetSchema).max(50).optional(),
    payTo: z.array(addressSchema).max(200).optional(),
  })
  .strict();

export const requireBondSchema = z
  .object({
    /** The guarantee's bond must hold at least this much USDC. */
    minBondUsd: usdAmountSchema.optional(),
    /** Measured uptime over the last 30 days, in percent (e.g. 99.5). No record yet = refused. */
    minUptimePct: z.number().min(90).max(100).optional(),
  })
  .strict();

export type RequireBond = z.output<typeof requireBondSchema>;

export const PERIODS = ['hourly', 'daily', 'weekly', 'monthly'] as const;
export type Period = (typeof PERIODS)[number];

/** Rolling window lengths. "daily" means the last 24 hours, not the calendar day. */
export const PERIOD_SECONDS: Record<Period, number> = {
  hourly: 3_600,
  daily: 86_400,
  weekly: 604_800,
  monthly: 2_592_000, // 30 days
};

export const policyRulesSchema = z
  .object({
    version: z.literal(1).default(1),
    limits: z
      .object({
        perRequest: usdAmountSchema.optional(),
        hourly: usdAmountSchema.optional(),
        daily: usdAmountSchema.optional(),
        weekly: usdAmountSchema.optional(),
        monthly: usdAmountSchema.optional(),
        /** Lifetime budget for the agent (or project). */
        total: usdAmountSchema.optional(),
      })
      .strict()
      .default({}),
    rateLimit: z
      .object({
        maxRequests: z.number().int().min(1).max(1_000_000),
        windowSeconds: z.number().int().min(1).max(2_592_000),
      })
      .strict()
      .optional(),
    /** If a list is present the payment must match it. An empty list allows nothing. */
    allow: listSchema.default({}),
    /** Deny always wins over allow. */
    deny: listSchema.default({}),
    schedule: z
      .object({
        timezone: z.string().refine(isValidTimeZone, 'IANA time zone such as "UTC"'),
        /** 0 = Sunday ... 6 = Saturday. */
        days: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
        /** Allowed hours [start, end) in the time zone, 0-24. */
        hours: z
          .object({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) })
          .strict()
          .refine((h) => h.end > h.start, 'hours.end must be after hours.start')
          .optional(),
      })
      .strict()
      .optional(),
    /** Refuse mainnet payments (useful while developing an agent). */
    testnetOnly: z.boolean().optional(),
    /**
     * Only pay endpoints backed by a Bonded API Guarantee that shows the bonded badge
     * (registered on Base, not paused, bond at or above its floor). Optionally also a
     * minimum bond and a minimum measured uptime over the last 30 days.
     */
    requireBond: requireBondSchema.optional(),
  })
  .strict();

export type PolicyRules = z.output<typeof policyRulesSchema>;
export type PolicyRulesInput = z.input<typeof policyRulesSchema>;

export const EMPTY_POLICY: PolicyRules = policyRulesSchema.parse({});

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Parses untrusted input (DB JSON, LLM output, API body) into a validated policy. */
export function parsePolicy(input: unknown): PolicyRules {
  return policyRulesSchema.parse(input ?? {});
}

export function safeParsePolicy(input: unknown) {
  return policyRulesSchema.safeParse(input ?? {});
}
