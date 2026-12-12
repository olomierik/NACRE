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
  // Page details (title, app manifest) go in <head> for every browser. By default Next.js
  // streams them into <body>, where Chrome and iPhones ignore the manifest and the app cannot
  // be installed (https://nextjs.org/docs/app/api-reference/config/next-config-js/htmlLimitedBots).
  htmlLimitedBots: /.*/,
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
