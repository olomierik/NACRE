/**
 * Webhooks, outbox style: events are written as WebhookDelivery rows in the same
 * transaction as the change that caused them, and a worker sends them with retries.
 */

import {
  ALERT_FORMATS,
  alertRequest,
  alertText,
  signWebhook,
  WEBHOOK_SIGNATURE_HEADER,
  type AlertFormat,
  type AlertTarget,
} from '@aetherpay/core';
import { decryptSecret, type PrismaClient } from '@aetherpay/db';

export { enqueueEvent } from '@aetherpay/db';
import type { Logger } from '../logger.js';
import { safePost } from './safe-http.js';

/** Delay before attempt n+1 (seconds). After the last one the delivery is FAILED. */
export const RETRY_SCHEDULE_S = [10, 60, 300, 1800, 7200, 21600, 43200, 86400];

export interface WebhookWorkerOptions {
  prisma: PrismaClient;
  encryptionKey: Buffer;
  logger: Logger;
  allowPrivateUrls: boolean;
  batchSize?: number;
  /** Dashboard base URL for links in alert messages. */
  dashboardUrl?: string;
  /** Injected for tests. */
  post?: typeof safePost;
  now?: () => Date;
}

/** The message request for an alert-channel delivery. */
function alertDelivery(
  d: {
    eventType: string;
    payload: unknown;
    endpoint: { targetEncrypted: string | null };
  },
  format: AlertFormat,
  opts: Pick<WebhookWorkerOptions, 'encryptionKey' | 'dashboardUrl'>,
): { url: string; body: string } {
  if (!d.endpoint.targetEncrypted) throw new Error('Alert channel has no target');
  const target = JSON.parse(
    decryptSecret(d.endpoint.targetEncrypted, opts.encryptionKey),
  ) as AlertTarget;
  const payload = d.payload as { projectId?: string; data?: Record<string, unknown> };
  const base = (opts.dashboardUrl ?? 'https://ericacfo.com').replace(/\/+$/, '');
  const page = d.eventType === 'approval.requested' ? '/approvals' : '';
  const link = payload.projectId ? `${base}/projects/${payload.projectId}${page}` : base;
  return alertRequest(format, target, alertText(d.eventType, payload.data ?? {}, link));
}

/** Claims and sends due deliveries once. Returns how many were attempted. */
export async function runWebhookBatch(opts: WebhookWorkerOptions): Promise<number> {
  const { prisma, logger } = opts;
  const now = opts.now?.() ?? new Date();
  const post = opts.post ?? safePost;

  // Claim with SKIP LOCKED + a lease, so several workers never send the same delivery.
  const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "WebhookDelivery" SET "lockedUntil" = ${new Date(now.getTime() + 60_000)}
    WHERE id IN (
      SELECT id FROM "WebhookDelivery"
      WHERE status = 'PENDING' AND "nextAttemptAt" <= ${now}
        AND ("lockedUntil" IS NULL OR "lockedUntil" < ${now})
      ORDER BY "nextAttemptAt"
      LIMIT ${opts.batchSize ?? 20}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`;
  if (claimed.length === 0) return 0;

  const deliveries = await prisma.webhookDelivery.findMany({
    where: { id: { in: claimed.map((c) => c.id) } },
    include: { endpoint: true },
  });

  await Promise.all(
    deliveries.map(async (d) => {
      const attempts = d.attempts + 1;
      if (!d.endpoint.enabled) {
        await prisma.webhookDelivery.update({
          where: { id: d.id },
          data: { status: 'FAILED', lastError: 'Endpoint disabled', lockedUntil: null },
        });
        return;
      }
      const body = JSON.stringify(d.payload);
      let status: number | undefined;
      let error: string | undefined;
      try {
        const format = d.endpoint.format;
        // Alert channel: a short message for people, sent to the decrypted target.
        const isAlert = (ALERT_FORMATS as readonly string[]).includes(format);
        const req = isAlert ? alertDelivery(d, format as AlertFormat, opts) : null;
        const secret = req ? '' : decryptSecret(d.endpoint.secretEncrypted, opts.encryptionKey);
        const ts = Math.floor(Date.now() / 1000);
        const res = req
          ? await post(
              req.url,
              req.body,
              { 'Content-Type': 'application/json', 'User-Agent': 'AetherPay-Alerts/1.0' },
              { allowPrivate: opts.allowPrivateUrls },
            )
          : await post(
              d.endpoint.url,
              body,
              {
                'Content-Type': 'application/json',
                'User-Agent': 'AetherPay-Webhooks/1.0',
                [WEBHOOK_SIGNATURE_HEADER]: signWebhook(secret, body, ts),
                'AetherPay-Event-Id': d.eventId,
                'AetherPay-Event-Type': d.eventType,
              },
              { allowPrivate: opts.allowPrivateUrls },
            );
        status = res.status;
        if (res.status < 200 || res.status >= 300) error = `HTTP ${String(res.status)}`;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }

      if (!error) {
        await prisma.webhookDelivery.update({
          where: { id: d.id },
          data: {
            status: 'SUCCEEDED',
            attempts,
            lastStatus: status ?? null,
            lastError: null,
            deliveredAt: new Date(),
            lockedUntil: null,
          },
        });
        return;
      }
      const delay = RETRY_SCHEDULE_S[attempts - 1];
      const giveUp = delay === undefined;
      logger.warn(
        { deliveryId: d.id, endpointId: d.endpointId, attempts, status, error, giveUp },
        'webhook delivery failed',
      );
      await prisma.webhookDelivery.update({
        where: { id: d.id },
        data: {
          status: giveUp ? 'FAILED' : 'PENDING',
          attempts,
          lastStatus: status ?? null,
          lastError: error.slice(0, 500),
          ...(giveUp ? {} : { nextAttemptAt: new Date(now.getTime() + delay * 1000) }),
          lockedUntil: null,
        },
      });
    }),
  );
  return deliveries.length;
}

/** Polls for due deliveries until stopped. */
export function startWebhookWorker(opts: WebhookWorkerOptions & { intervalMs?: number }): {
  stop: () => Promise<void>;
} {
  const controller = new AbortController();
  const stopped = (): boolean => controller.signal.aborted;
  let current: Promise<number> = Promise.resolve(0);
  const tick = async (): Promise<void> => {
    if (stopped()) return;
    current = runWebhookBatch(opts).catch((err: unknown) => {
      opts.logger.error({ err }, 'webhook worker batch failed');
      return 0;
    });
    const n = await current;
    if (stopped()) return;
    setTimeout(() => void tick(), n > 0 ? 0 : (opts.intervalMs ?? 2000)).unref();
  };
  void tick();
  return {
    stop: async () => {
      controller.abort();
      await current;
    },
  };
}
