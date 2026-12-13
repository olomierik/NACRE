/**
 * Monitor probe reports. Each probe is signed by the monitor's key (EIP-191), so a report can
 * be checked later against the monitor that made it, and a provider can dispute it with its
 * own logs. Monitors call /bonded/health every minute and one paid sample endpoint every 10.
 */
import { z } from 'zod';

export const PAID_PROBE_EVERY_MINUTES = 10;
export const PROBE_TIMEOUT_MS = 10_000;

export const probeReportSchema = z
  .object({
    guaranteeId: z.string().min(1).max(64),
    kind: z.enum(['health', 'paid']),
    /** Start of the minute probed, Unix ms (a multiple of 60 000). */
    at: z
      .number()
      .int()
      .refine((n) => n % 60_000 === 0, 'at must be a minute start'),
    /** HTTP status, 0 for a timeout or network failure. */
    status: z.number().int().min(0).max(999),
    ok: z.boolean(),
    latencyMs: z.number().int().min(0).max(600_000).nullable(),
    schemaOk: z.boolean().nullable(),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  })
  .strict();
export type ProbeReport = z.output<typeof probeReportSchema>;

export const probeBatchSchema = z
  .object({
    monitor: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    region: z.string().min(1).max(40),
    probes: z.array(probeReportSchema).min(1).max(1000),
  })
  .strict();

/** The exact text a monitor signs for one probe. */
export function probeMessage(region: string, p: Omit<ProbeReport, 'signature'>): string {
  return [
    'bonded-probe:v1',
    p.guaranteeId,
    region,
    p.kind,
    String(p.at),
    String(p.status),
    p.ok ? '1' : '0',
    p.latencyMs === null ? '-' : String(p.latencyMs),
    p.schemaOk === null ? '-' : p.schemaOk ? '1' : '0',
  ].join(':');
}

/**
 * Monitors authenticate their API calls by signing this line (EIP-191) with their key, sent
 * as `X-Monitor-Address`, `X-Monitor-Time` (Unix seconds) and `X-Monitor-Signature`.
 * The API accepts a time within 5 minutes of its clock.
 */
export function monitorAuthMessage(method: string, path: string, unixSeconds: number): string {
  return `bonded-monitor:v1:${method.toUpperCase()}:${path}:${String(unixSeconds)}`;
}

export const MONITOR_AUTH_SKEW_SECONDS = 300;

/** A root a monitor is asked to check and sign (GET /v1/monitor/roots). */
export interface RootToSign {
  guaranteeId: string;
  onchainId: string;
  epoch: number;
  root: `0x${string}`;
  total: string;
  coveredVolume: string;
}
