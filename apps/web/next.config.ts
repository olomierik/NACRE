import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

// Share the repo-root .env with the API in local dev. Real env vars take precedence.
const rootEnv = path.resolve(import.meta.dirname, '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@nacre/shared'],
};

export default nextConfig;
