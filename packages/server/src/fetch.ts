/**
 * Fetch-API adapter: wraps a `(Request) => Response` handler. Works with Next.js App
 * Router route handlers (15 and 16), Bun, Deno and Cloudflare-style runtimes.
 *
 *   // app/api/weather/route.ts
 *   export const GET = withPayment(aether, { price: '$0.01' }, async () => Response.json({ ok: true }));
 *
 * Settlement happens after the handler succeeds; if the handler throws or returns an
 * error status, the verified payment is cancelled and nothing is charged.
 */
import {
  FacilitatorResponseError,
  SETTLEMENT_OVERRIDES_HEADER,
  getFacilitatorResponseError,
  prepareHttpServer,
  withPrivateCacheControl,
  type HTTPAdapter,
  type HTTPRequestContext,
  type RouteConfig,
} from '@x402/core/server';
import type { AetherPay, PaidRoute } from './aetherpay.js';

class FetchAdapter implements HTTPAdapter {
  private readonly url: URL;
  constructor(
    private readonly req: Request,
    private readonly body: unknown,
  ) {
    this.url = new URL(req.url);
  }
  getHeader(name: string) {
    return this.req.headers.get(name) ?? undefined;
  }
  getMethod() {
    return this.req.method;
  }
  getPath() {
    return this.url.pathname;
  }
  getUrl() {
    return this.req.url;
  }
  getAcceptHeader() {
    return this.req.headers.get('accept') ?? '';
  }
  getUserAgent() {
    return this.req.headers.get('user-agent') ?? '';
  }
  getQueryParams() {
    const out: Record<string, string | string[]> = {};
    for (const key of new Set(this.url.searchParams.keys())) {
      const all = this.url.searchParams.getAll(key);
      out[key] = all.length === 1 ? (all[0] ?? '') : all;
    }
    return out;
  }
  getQueryParam(name: string) {
    const all = this.url.searchParams.getAll(name);
    if (all.length === 0) return undefined;
    return all.length === 1 ? all[0] : all;
  }
  getBody() {
    return this.body;
  }
}

function htmlBody(body: unknown): string {
  return typeof body === 'string' ? body : '';
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export type FetchHandler<C extends unknown[] = []> = (
  req: Request,
  ...rest: C
) => Response | Promise<Response>;

export function withPayment<C extends unknown[]>(
  aether: AetherPay,
  route: PaidRoute | RouteConfig,
  handler: FetchHandler<C>,
): (req: Request, ...rest: C) => Promise<Response> {
  const httpServer = aether.httpServer(route);
  const { init } = prepareHttpServer(httpServer, undefined, true);

  return async (req: Request, ...rest: C): Promise<Response> => {
    let body: unknown;
    if ((req.headers.get('content-type') ?? '').includes('application/json')) {
      try {
        body = await req.clone().json();
      } catch {
        body = undefined;
      }
    }
    const adapter = new FetchAdapter(req, body);
    const path = adapter.getPath();
    let decodedPath = path;
    try {
      decodedPath = decodeURIComponent(path);
    } catch {
      // keep raw path
    }
    const context: HTTPRequestContext = {
      adapter,
      path,
      decodedPath,
      method: req.method,
      paymentHeader: adapter.getHeader('payment-signature') ?? adapter.getHeader('x-payment'),
    } as HTTPRequestContext;

    try {
      await init();
    } catch (err) {
      const fe = getFacilitatorResponseError(err);
      return json({ error: fe ? fe.message : 'Payment service unavailable' }, fe ? 502 : 500);
    }

    let result;
    try {
      result = await httpServer.processHTTPRequest(context);
    } catch (err) {
      if (err instanceof FacilitatorResponseError) return json({ error: err.message }, 502);
      return json({ error: 'Internal Server Error' }, 500);
    }

    if (result.type === 'no-payment-required') return await handler(req, ...rest);
    if (result.type === 'payment-error') {
      const { response } = result;
      if (response.isHtml) {
        return new Response(htmlBody(response.body), {
          status: response.status,
          headers: { 'Content-Type': 'text/html; charset=utf-8', ...response.headers },
        });
      }
      return json(response.body ?? {}, response.status, response.headers);
    }

    const {
      cancellationDispatcher,
      beforeHandlerSettlement,
      paymentPayload,
      paymentRequirements,
      declaredExtensions,
    } = result;
    let res: Response;
    try {
      res = await handler(req, ...rest);
    } catch (error) {
      const cancel = await cancellationDispatcher.cancel({ reason: 'handler_threw', error });
      if (!beforeHandlerSettlement && !cancel) throw error;
      const failed = json({ error: 'Internal Server Error' }, 500);
      const h = httpServer.createFailurePathSettlementHeaders(
        cancel,
        beforeHandlerSettlement,
        paymentPayload,
        null,
      );
      for (const [k, v] of Object.entries(h ?? {})) failed.headers.set(k, v);
      return failed;
    }

    if (res.status >= 400) {
      const cancel = await cancellationDispatcher.cancel({
        reason: 'handler_failed',
        responseStatus: res.status,
      });
      const out = new Response(res.body, res);
      out.headers.delete(SETTLEMENT_OVERRIDES_HEADER);
      const h = httpServer.createFailurePathSettlementHeaders(
        cancel,
        beforeHandlerSettlement,
        paymentPayload,
        out.headers.get('Cache-Control'),
      );
      for (const [k, v] of Object.entries(h ?? {})) out.headers.set(k, v);
      return out;
    }

    const responseBody = Buffer.from(await res.arrayBuffer());
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      responseHeaders[k] = v;
    });
    try {
      const settle = await httpServer.processSettlement(
        paymentPayload,
        paymentRequirements,
        declaredExtensions,
        { request: context, responseBody, responseHeaders },
        undefined,
        beforeHandlerSettlement,
      );
      if (!settle.success) {
        const r = settle.response;
        return r.isHtml
          ? new Response(htmlBody(r.body), { status: r.status, headers: r.headers })
          : json(r.body ?? {}, r.status, r.headers);
      }
      const out = new Response(res.body === null ? null : responseBody, {
        status: res.status,
        headers: res.headers,
      });
      out.headers.delete('transfer-encoding');
      out.headers.delete('content-length');
      for (const [k, v] of Object.entries(settle.headers)) out.headers.set(k, v);
      out.headers.set('Cache-Control', withPrivateCacheControl(out.headers.get('Cache-Control')));
      out.headers.delete(SETTLEMENT_OVERRIDES_HEADER);
      return out;
    } catch (err) {
      if (err instanceof FacilitatorResponseError) return json({ error: err.message }, 502);
      return json({}, 402);
    }
  };
}
