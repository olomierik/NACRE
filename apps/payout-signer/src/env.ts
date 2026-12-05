import { readFileSync } from 'node:fs';
import { isValidMnemonic, parsePrl } from '@nacre/wallet-core';
import { z } from 'zod';

const prl = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v, ctx) => {
      try {
        return parsePrl(v);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be a PRL amount like 100 or 0.5' });
        return z.NEVER;
      }
    });

const schema = z.object({
  /** The API's base URL; the signer only ever connects out to it. */
  SIGNER_API_URL: z.url({ protocol: /^https?$/ }),
  /** Same value as the API's PAYOUT_SIGNER_TOKEN. */
  SIGNER_API_TOKEN: z.string().min(32),
  /** The Ed25519 public key of the API's PAYOUT_BATCH_SIGNING_KEY (base64, 32 bytes). */
  SIGNER_BATCH_PUBLIC_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be a base64 32-byte key'),
  PEARL_NETWORK: z.enum(['mainnet', 'testnet', 'testnet2', 'regtest']),
  /** The hot wallet's BIP-39 mnemonic, preferably as a file (e.g. a container secret). */
  SIGNER_MNEMONIC_FILE: z.string().optional(),
  SIGNER_MNEMONIC: z.string().optional(),
  /** Spending caps (PRL), enforced here whatever the API sends. */
  SIGNER_MAX_PAYOUT_PRL: prl('1000'),
  SIGNER_MAX_BATCH_PRL: prl('10000'),
  SIGNER_MAX_DAILY_PRL: prl('10000'),
  SIGNER_MAX_FEE_RATE: z.coerce.bigint().min(1n).max(10_000n).default(100n),
  /** Where the journal lives (a persistent volume). */
  SIGNER_STATE_DIR: z.string().default('./signer-state'),
  SIGNER_POLL_MS: z.coerce.number().int().min(5_000).default(60_000),
});

export type SignerEnv = Omit<z.infer<typeof schema>, 'SIGNER_MNEMONIC' | 'SIGNER_MNEMONIC_FILE'> & {
  mnemonic: string;
};

/**
 * Validates the signer's configuration. Errors name the variable, never its value. The
 * mnemonic is returned to the caller and removed from `source` so it does not linger in the
 * process environment (child processes, crash dumps).
 */
export function parseSignerEnv(
  source: Record<string, string | undefined> = process.env,
): SignerEnv {
  const r = schema.safeParse(source);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid signer configuration:\n${lines.join('\n')}`);
  }
  const { SIGNER_MNEMONIC, SIGNER_MNEMONIC_FILE, ...rest } = r.data;
  const mnemonic = SIGNER_MNEMONIC_FILE
    ? readFileSync(SIGNER_MNEMONIC_FILE, 'utf8').trim()
    : (SIGNER_MNEMONIC ?? '');
  delete source.SIGNER_MNEMONIC;
  if (!isValidMnemonic(mnemonic)) {
    throw new Error(
      'Invalid signer configuration:\n  - SIGNER_MNEMONIC(_FILE): missing or not a valid BIP-39 mnemonic',
    );
  }
  return { ...rest, mnemonic };
}
