/**
 * The `guarantee` block a bonded seller adds to its /.well-known/x402 manifest, so agents
 * (and marketplaces such as the Privex listings) see the bond before paying.
 */
import { z } from 'zod';

export const manifestGuaranteeSchema = z
  .object({
    id: z.string().min(1).max(64),
    /** CAIP-2 network of the contracts, e.g. eip155:8453. */
    network: z.string().regex(/^eip155:\d{1,12}$/),
    registry: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    bondVault: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    onchainId: z
      .string()
      .regex(/^\d{1,30}$/)
      .nullable(),
    bondUsd: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/),
    promises: z
      .object({
        uptimePct: z.string(),
        p95LatencyMs: z.number().int(),
        maxErrorRatePct: z.string(),
        payoutMultiple: z.number().int(),
        epochCapUsd: z.string(),
      })
      .strict(),
    /** Public reliability page. */
    reliabilityUrl: z.url(),
    /** Where agents check it in code (REST), and the MCP server with guarantee_lookup. */
    lookupUrl: z.url(),
  })
  .strict();
export type ManifestGuarantee = z.output<typeof manifestGuaranteeSchema>;

/** Reads the block from a manifest; anything malformed is ignored (the listing still works). */
export function readManifestGuarantee(manifest: unknown): ManifestGuarantee | null {
  if (typeof manifest !== 'object' || manifest === null) return null;
  const r = manifestGuaranteeSchema.safeParse((manifest as { guarantee?: unknown }).guarantee);
  return r.success ? r.data : null;
}
