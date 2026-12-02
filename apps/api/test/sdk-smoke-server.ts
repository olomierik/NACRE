/**
 * Manual smoke helper: starts a mock upstream + Nacre API on the test database with a
 * seeded test catalogue, prints the base URL and an API key, and stays up until killed.
 * Used to run other SDKs (e.g. Python) against Nacre:  pnpm exec tsx test/sdk-smoke-server.ts
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { buildTestApp, resetDb } from './helpers.js';
import { createApiKey, seedTestCatalog } from './inference-fixtures.js';
import { startMockUpstream } from './mock-upstream.js';

const upstream = await startMockUpstream();
const { app, db } = await buildTestApp();
await resetDb(db);
await seedTestCatalog(db, upstream.url);
const { secret } = await createApiKey(db, randomUUID());
const baseURL = `${await app.listen({ port: 0, host: '127.0.0.1' })}/v1`;
const out = process.argv[2];
if (out) writeFileSync(out, JSON.stringify({ baseURL, apiKey: secret }));
process.stdout.write(`baseURL=${baseURL}\n`);
