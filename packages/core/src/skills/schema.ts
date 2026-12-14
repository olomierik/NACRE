/**
 * Skills marketplace: what a seller lists, and the test cases the platform runs to verify it.
 *
 * A skill is one of two kinds:
 * - INSTRUCTIONS: a written procedure (like a SKILL.md) that the buyer's AI client follows.
 *   Claude reads it through the connector; the platform can also run it on its own model
 *   (for trials, checks and the browser extension).
 * - ENDPOINT: an HTTPS endpoint the seller runs. The platform sends it the input, signed,
 *   and returns its output. The seller's code never runs on the platform or the buyer's machine.
 */
import { z } from 'zod';
import { usdAmountSchema } from '../policy/schema.js';

export const SKILL_CATEGORIES = [
  'writing',
  'research',
  'data-extraction',
  'coding',
  'marketing',
  'finance',
  'productivity',
  'other',
] as const;
export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

export const SKILL_CATEGORY_LABELS: Readonly<Record<SkillCategory, string>> = {
  writing: 'Writing',
  research: 'Research',
  'data-extraction': 'Data extraction',
  coding: 'Coding',
  marketing: 'Marketing',
  finance: 'Finance',
  productivity: 'Productivity',
  other: 'Other',
};

export const SKILL_KINDS = ['INSTRUCTIONS', 'ENDPOINT'] as const;
export type SkillKind = (typeof SKILL_KINDS)[number];

/** Highest price per run a seller can set. */
export const MAX_SKILL_PRICE_USD = '100';
/** Longest input accepted by a run, in characters. */
export const MAX_SKILL_INPUT_CHARS = 50_000;
/** Longest output kept from a run, in characters. */
export const MAX_SKILL_OUTPUT_CHARS = 50_000;

export const skillSlugSchema = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/,
    '3–48 characters: lowercase letters, digits and dashes, not at the start or end',
  );

const httpsUrl = z
  .url()
  .max(2048)
  .refine((u) => u.startsWith('https://'), 'must start with https://');

const priceSchema = usdAmountSchema.refine(
  (v) => Number(v) <= Number(MAX_SKILL_PRICE_USD),
  `at most $${MAX_SKILL_PRICE_USD} per run`,
);

/** The editable listing. Publishing freezes it into an immutable version. */
export const skillDraftSchema = z
  .object({
    name: z.string().trim().min(3).max(80),
    summary: z.string().trim().min(10).max(200),
    description: z.string().trim().max(8000).default(''),
    category: z.enum(SKILL_CATEGORIES),
    kind: z.enum(SKILL_KINDS),
    /** INSTRUCTIONS: the procedure. ENDPOINT: optional usage notes for the buyer's AI. */
    instructions: z.string().trim().max(20_000).default(''),
    endpointUrl: httpsUrl.optional(),
    /** What to send as input, e.g. "The text of one invoice". Shown to buyers and to AI clients. */
    inputHint: z.string().trim().min(3).max(500),
    priceUsd: priceSchema,
    /** Free runs each buyer gets before paying (try before you buy). */
    freeTrialRuns: z.number().int().min(0).max(20).default(3),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.kind === 'INSTRUCTIONS' && d.instructions.length < 20) {
      ctx.addIssue({
        code: 'custom',
        path: ['instructions'],
        message: 'Write the instructions (at least 20 characters)',
      });
    }
    if (d.kind === 'ENDPOINT' && !d.endpointUrl) {
      ctx.addIssue({ code: 'custom', path: ['endpointUrl'], message: 'Enter the https endpoint' });
    }
  });
export type SkillDraft = z.output<typeof skillDraftSchema>;
export type SkillDraftInput = z.input<typeof skillDraftSchema>;

// ---------------------------------------------------------------------------------------------
// Test cases
// ---------------------------------------------------------------------------------------------

const text = z.string().min(1).max(500);
const caseSensitive = z.boolean().optional();

/**
 * Checks on a run's output. Deliberately no regular expressions: the platform grades
 * untrusted patterns on its own servers, and a bad pattern can hang a process.
 */
export const skillCheckSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('contains'), value: text, caseSensitive }).strict(),
  z.object({ type: z.literal('not_contains'), value: text, caseSensitive }).strict(),
  z
    .object({
      type: z.literal('contains_all'),
      values: z.array(text).min(1).max(20),
      caseSensitive,
    })
    .strict(),
  z
    .object({
      type: z.literal('contains_any'),
      values: z.array(text).min(1).max(20),
      caseSensitive,
    })
    .strict(),
  z.object({ type: z.literal('equals'), value: z.string().max(5000), caseSensitive }).strict(),
  z.object({ type: z.literal('json_valid') }).strict(),
  z
    .object({
      type: z.literal('json_field_equals'),
      /** Dot path into the JSON output, e.g. "invoice.total" or "items.0.name". */
      path: z
        .string()
        .min(1)
        .max(200)
        .regex(/^[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+)*$/, 'dot path like "invoice.total"'),
      value: z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
    })
    .strict(),
  z.object({ type: z.literal('min_length'), chars: z.number().int().min(1).max(50_000) }).strict(),
  z.object({ type: z.literal('max_length'), chars: z.number().int().min(1).max(50_000) }).strict(),
  z.object({ type: z.literal('max_ms'), ms: z.number().int().min(100).max(120_000) }).strict(),
]);
export type SkillCheck = z.output<typeof skillCheckSchema>;

export const skillTestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    input: z.string().max(20_000),
    checks: z.array(skillCheckSchema).min(1).max(10),
    /** Hidden tests are graded but never shown to buyers. */
    hidden: z.boolean().default(false),
  })
  .strict();
export type SkillTestDef = z.output<typeof skillTestSchema>;
export type SkillTestInput = z.input<typeof skillTestSchema>;

/**
 * A file of skills a seller writes elsewhere and imports in one go:
 * `{ "skills": [{ "slug": …, "draft": { … }, "tests": [ … ] }] }`.
 */
export const skillImportSchema = z
  .object({
    skills: z
      .array(
        z
          .object({
            slug: skillSlugSchema,
            draft: skillDraftSchema,
            tests: z.array(skillTestSchema).min(1).max(15),
          })
          .strict(),
      )
      .min(1)
      .max(20)
      .refine((s) => new Set(s.map((x) => x.slug)).size === s.length, 'two skills share a slug'),
  })
  .strict();
export type SkillImport = z.output<typeof skillImportSchema>;

/** Plain-English description of a check, for listings and the seller console. */
export function describeCheck(c: SkillCheck): string {
  const q = (v: string) => `“${v}”`;
  switch (c.type) {
    case 'contains':
      return `contains ${q(c.value)}`;
    case 'not_contains':
      return `does not contain ${q(c.value)}`;
    case 'contains_all':
      return `contains all of ${c.values.map(q).join(', ')}`;
    case 'contains_any':
      return `contains one of ${c.values.map(q).join(', ')}`;
    case 'equals':
      return `is exactly ${q(c.value)}`;
    case 'json_valid':
      return 'is valid JSON';
    case 'json_field_equals':
      return `JSON field ${c.path} is ${JSON.stringify(c.value)}`;
    case 'min_length':
      return `is at least ${String(c.chars)} characters`;
    case 'max_length':
      return `is at most ${String(c.chars)} characters`;
    case 'max_ms':
      return `answers within ${String(c.ms)} ms`;
  }
}

export const skillChecksSchema = z.array(skillCheckSchema).max(10);

/** Checks as stored (JSON); invalid data reads as no checks. */
export function parseSkillChecks(raw: unknown): SkillCheck[] {
  const r = skillChecksSchema.safeParse(raw);
  return r.success ? r.data : [];
}
