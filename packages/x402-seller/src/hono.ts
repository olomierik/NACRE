/**
 * Hono adapter. Register it before the x402 payment middleware, so it sees the settled call:
 *
 *   app.use(bondedHono(seller));
 *   app.use(aetherpayHono(aether, { 'GET /forecast': { price: '$0.01' } }));
 *
 * It also answers GET /bonded/health.
 */
import type { MiddlewareHandler } from 'hono';
import { HEALTH_PATH, RECEIPT_HEADER, REQUEST_HASH_HEADER, type BondedSeller } from './seller.js';

export function bondedHono(seller: BondedSeller): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === 'GET' && c.req.path === HEALTH_PATH) {
      c.header('Cache-Control', 'no-store');
      return c.json(seller.health());
    }
    const startedAt = Date.now();
    // Hono caches the body, so handlers can still read it.
    const body = c.req.method === 'GET' || c.req.method === 'HEAD' ? '' : await c.req.text();
    await next();
    const res = c.res;
    const paymentResponse =
      res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
    if (!paymentResponse) return;
    const url = new URL(c.req.url);
    const value = await seller.receiptHeaderFor({
      method: c.req.method,
      pathWithQuery: url.pathname + url.search,
      body,
      requestHashHeader: c.req.header(REQUEST_HASH_HEADER) ?? null,
      paymentResponseHeader: paymentResponse,
      paymentSignatureHeader:
        c.req.header('payment-signature') ?? c.req.header('x-payment') ?? null,
      status: res.status,
      responseBody: await res.clone().text(),
      contentType: res.headers.get('content-type'),
      startedAt,
    });
    if (!value) return;
    const out = new Response(res.body, res);
    out.headers.set(RECEIPT_HEADER, value);
    c.res = out;
  };
}
