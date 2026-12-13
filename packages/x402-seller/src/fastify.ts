/**
 * Fastify: adds the receipt header to paid responses and GET /bonded/health. Call it on the
 * root instance (not inside an encapsulated plugin) so the hooks see every route:
 *
 *   registerBonded(app, seller);
 *
 * Without a raw body (for example from fastify-raw-body) the request hash comes from the
 * buyer's X-Bonded-Request-Hash header.
 */
import { HEALTH_PATH, RECEIPT_HEADER, REQUEST_HASH_HEADER, type BondedSeller } from './seller.js';

/** The parts of Fastify this uses (kept structural so Fastify is not a dependency). */
export interface FastifyLike {
  get(path: string, handler: () => Promise<unknown>): unknown;
  addHook(
    name: 'onSend',
    hook: (req: FastifyRequestLike, reply: FastifyReplyLike, payload: unknown) => Promise<unknown>,
  ): unknown;
}
export interface FastifyRequestLike {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody?: string | Buffer;
}
export interface FastifyReplyLike {
  statusCode: number;
  elapsedTime?: number;
  getHeader(name: string): number | string | string[] | undefined;
  header(name: string, value: string): unknown;
}

function one(v: number | string | string[] | undefined): string | null {
  if (v === undefined) return null;
  return Array.isArray(v) ? (v[0] ?? null) : String(v);
}

export function registerBonded(app: FastifyLike, seller: BondedSeller): void {
  app.get(HEALTH_PATH, () => Promise.resolve(seller.health()));
  app.addHook('onSend', async (req, reply, payload) => {
    const paymentResponse =
      one(reply.getHeader('payment-response')) ?? one(reply.getHeader('x-payment-response'));
    if (!paymentResponse) return payload;
    const body =
      typeof payload === 'string'
        ? payload
        : Buffer.isBuffer(payload)
          ? payload.toString('utf8')
          : '';
    const value = await seller.receiptHeaderFor({
      method: req.method,
      pathWithQuery: req.url,
      body: req.rawBody ?? null,
      requestHashHeader: one(req.headers[REQUEST_HASH_HEADER.toLowerCase()]),
      paymentResponseHeader: paymentResponse,
      paymentSignatureHeader:
        one(req.headers['payment-signature']) ?? one(req.headers['x-payment']),
      status: reply.statusCode,
      responseBody: body,
      contentType: one(reply.getHeader('content-type')),
      startedAt: Date.now() - Math.round(reply.elapsedTime ?? 0),
    });
    if (value) reply.header(RECEIPT_HEADER, value);
    return payload;
  });
}
