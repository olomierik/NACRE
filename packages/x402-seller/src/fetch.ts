/**
 * Fetch-API adapter (Next.js route handlers, Bun, Deno, Cloudflare). Wrap the handler that
 * already takes payment, so the x402 settlement header is on the response:
 *
 *   export const GET = withBondedReceipts(seller, withPayment(aether, { price: '$0.01' }, handler));
 */
import { RECEIPT_HEADER, REQUEST_HASH_HEADER, type BondedSeller } from './seller.js';

export function withBondedReceipts<C extends unknown[]>(
  seller: BondedSeller,
  handler: (req: Request, ...rest: C) => Response | Promise<Response>,
): (req: Request, ...rest: C) => Promise<Response> {
  return async (req, ...rest) => {
    const startedAt = Date.now();
    const url = new URL(req.url);
    const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.clone().text();
    const res = await handler(req, ...rest);
    const paymentResponse =
      res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
    if (!paymentResponse) return res;
    const responseBody = await res.clone().text();
    const value = await seller.receiptHeaderFor({
      method: req.method,
      pathWithQuery: url.pathname + url.search,
      body,
      requestHashHeader: req.headers.get(REQUEST_HASH_HEADER),
      paymentResponseHeader: paymentResponse,
      paymentSignatureHeader: req.headers.get('payment-signature') ?? req.headers.get('x-payment'),
      status: res.status,
      responseBody,
      contentType: res.headers.get('content-type'),
      startedAt,
    });
    if (!value) return res;
    const out = new Response(res.body, res);
    out.headers.set(RECEIPT_HEADER, value);
    return out;
  };
}

/** GET /bonded/health: free, unpaid, answers as long as the service is up. */
export function bondedHealthHandler(seller: BondedSeller): () => Response {
  return () => Response.json(seller.health(), { headers: { 'Cache-Control': 'no-store' } });
}
