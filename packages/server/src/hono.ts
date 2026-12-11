/**
 * Hono adapter.
 *
 *   app.use(aetherpayHono(aether, { 'GET /weather': { price: '$0.01' } }));
 */
import { paymentMiddlewareFromHTTPServer } from '@x402/hono';
import type { AetherPay, AetherPayRoutes } from './aetherpay.js';

export function aetherpayHono(aether: AetherPay, routes: AetherPayRoutes) {
  return paymentMiddlewareFromHTTPServer(aether.httpServer(routes));
}
