/**
 * Express adapter.
 *
 *   app.use(aetherpayExpress(aether, { 'GET /weather': { price: '$0.01' } }));
 */
import { paymentMiddlewareFromHTTPServer } from '@x402/express';
import type { AetherPay, AetherPayRoutes } from './aetherpay.js';

export function aetherpayExpress(aether: AetherPay, routes: AetherPayRoutes) {
  return paymentMiddlewareFromHTTPServer(aether.httpServer(routes));
}
