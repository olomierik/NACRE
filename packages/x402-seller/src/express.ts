/**
 * Express adapter. Register it before the x402 payment middleware:
 *
 *   app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf } })); // optional
 *   app.use(bondedExpress(seller));
 *   app.use(aetherpayExpress(aether, { 'GET /forecast': { price: '$0.01' } }));
 *
 * Paid responses are held until they end so the receipt header can cover the body (fine for
 * JSON APIs; do not use it on streaming routes). Without `req.rawBody` the request hash comes
 * from the buyer's X-Bonded-Request-Hash header. It also answers GET /bonded/health.
 */
import type { NextFunction, Request, Response } from 'express';
import { HEALTH_PATH, RECEIPT_HEADER, REQUEST_HASH_HEADER, type BondedSeller } from './seller.js';

type Chunk = string | Uint8Array;
type Cb = (err?: Error | null) => void;

function toBuffer(chunk: Chunk, enc?: BufferEncoding): Buffer {
  return typeof chunk === 'string' ? Buffer.from(chunk, enc ?? 'utf8') : Buffer.from(chunk);
}

function header(v: number | string | string[] | undefined): string | null {
  if (v === undefined) return null;
  return Array.isArray(v) ? (v[0] ?? null) : String(v);
}

export function bondedExpress(seller: BondedSeller) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' && req.path === HEALTH_PATH) {
      res.set('Cache-Control', 'no-store').json(seller.health());
      return;
    }
    const startedAt = Date.now();
    const raw = (req as Request & { rawBody?: Buffer | string }).rawBody;
    // Kept unbound on purpose: they are put back on `res` and called as its methods.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const orig = { writeHead: res.writeHead, write: res.write, end: res.end };
    const chunks: Buffer[] = [];
    let head: unknown[] | null = null;

    res.writeHead = ((...args: unknown[]) => {
      head = args;
      return res;
    }) as typeof res.writeHead;
    res.write = ((chunk: Chunk, enc?: BufferEncoding | Cb, cb?: Cb) => {
      chunks.push(toBuffer(chunk, typeof enc === 'string' ? enc : undefined));
      const done = typeof enc === 'function' ? enc : cb;
      done?.();
      return true;
    }) as typeof res.write;
    res.end = ((chunk?: Chunk | Cb, enc?: BufferEncoding | Cb, cb?: Cb) => {
      let done: Cb | undefined = cb;
      if (typeof chunk === 'function') done = chunk;
      else if (typeof enc === 'function') done = enc;
      if (chunk !== undefined && typeof chunk !== 'function') {
        chunks.push(toBuffer(chunk, typeof enc === 'string' ? enc : undefined));
      }
      const body = Buffer.concat(chunks);
      const status = typeof head?.[0] === 'number' ? head[0] : res.statusCode;
      const finish = () => {
        // Node's end() calls writeHead() itself, so put the real methods back first.
        res.writeHead = orig.writeHead;
        res.write = orig.write;
        res.end = orig.end;
        if (head) (res.writeHead as (...a: unknown[]) => Response)(...head);
        (res.end as (chunk: Buffer, cb?: Cb) => Response)(body, done);
      };
      const paymentResponse =
        header(res.getHeader('payment-response')) ?? header(res.getHeader('x-payment-response'));
      if (!paymentResponse) {
        finish();
        return res;
      }
      seller
        .receiptHeaderFor({
          method: req.method,
          pathWithQuery: req.originalUrl,
          body: raw ?? null,
          requestHashHeader: req.get(REQUEST_HASH_HEADER) ?? null,
          paymentResponseHeader: paymentResponse,
          paymentSignatureHeader: req.get('payment-signature') ?? req.get('x-payment') ?? null,
          status,
          responseBody: body.toString('utf8'),
          contentType: header(res.getHeader('content-type')),
          startedAt,
        })
        .then((value) => {
          if (value && !res.headersSent) res.setHeader(RECEIPT_HEADER, value);
        })
        .catch(() => undefined)
        .finally(finish);
      return res;
    }) as typeof res.end;
    next();
  };
}
