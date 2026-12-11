import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const config: NextConfig = {
  poweredByHeader: false,
  // Asset logos (see packages/core/src/vaults/assets.ts) go through the image proxy, so
  // visitors' browsers only talk to our domain.
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'coin-images.coingecko.com', pathname: '/coins/images/**' },
      { protocol: 'https', hostname: 'financialmodelingprep.com', pathname: '/image-stock/**' },
    ],
  },
  // Prisma's driver adapter and pg are loaded at runtime on the server, not bundled.
  serverExternalPackages: ['@aetherpay/db', '@prisma/client', '@prisma/adapter-pg', 'pg'],
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders }]);
  },
};

export default config;
