/**
 * Webhook signing, Stripe-style: header `AetherPay-Signature: t=<unix>,v1=<hex hmac>`.
 * The HMAC-SHA256 covers `${t}.${rawBody}`; receivers must reject stale timestamps.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_SIGNATURE_HEADER = 'AetherPay-Signature';
export const WEBHOOK_EVENT_TYPES = [
  'payment.authorized',
  'payment.denied',
  'payment.settled',
  'payment.failed',
  'agent.paused',
  'agent.resumed',
  'approval.requested',
  'guarantee.breached',
  'guarantee.under_bonded',
  'dispute.raised',
  'dispute.resolved',
  'payout.claimable',
  'webhook.test',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export interface WebhookEvent<T = Record<string, unknown>> {
  id: string;
  type: WebhookEventType;
  createdAt: string;
  projectId: string;
  data: T;
}

/** A new endpoint secret, shown once to the user (`whsec_` + 32 random bytes). */
export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

export function signWebhook(secret: string, rawBody: string, timestamp: number): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

export interface VerifyWebhookOptions {
  /** Max age of the signature in seconds (default 300). */
  toleranceSeconds?: number;
  now?: number;
}

/** Constant-time verification. Returns false on any mismatch, malformed header or stale timestamp. */
export function verifyWebhook(
  secret: string,
  rawBody: string,
  header: string | null | undefined,
  opts: VerifyWebhookOptions = {},
): boolean {
  if (!header) return false;
  const parts = new Map<string, string[]>();
  for (const piece of header.split(',')) {
    const idx = piece.indexOf('=');
    if (idx <= 0) continue;
    const k = piece.slice(0, idx).trim();
    const list = parts.get(k) ?? [];
    list.push(piece.slice(idx + 1).trim());
    parts.set(k, list);
  }
  const t = Number(parts.get('t')?.[0]);
  if (!Number.isInteger(t)) return false;
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? 300)) return false;
  const expected = Buffer.from(signWebhook(secret, rawBody, t).split('v1=')[1] ?? '', 'hex');
  // Several v1 values are allowed during secret rotation.
  return (parts.get('v1') ?? []).some((sig) => {
    const got = Buffer.from(sig, 'hex');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}
