/* eslint-disable no-console -- a build script; its output is the report */
/**
 * Bundles the extension into dist/ (load it in Chrome with "Load unpacked").
 * `--store` makes the Chrome Web Store build: minified, and able to reach api.privex.world
 * only, so the store shows no "read and change all your data" warning.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');
const store = process.argv.includes('--store');
const production = store || process.env.NODE_ENV === 'production';

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(root, 'src/background.ts'), join(root, 'src/sidepanel.ts')],
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: production,
  sourcemap: production ? false : 'linked',
  logLevel: 'warning',
});
await cp(join(root, 'static'), out, { recursive: true });
const manifestPath = join(out, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
if (store) delete manifest.optional_host_permissions;
// Test builds only: let the extension reach a local API without a permission prompt.
else if (process.env.EXTENSION_TEST_HOSTS)
  manifest.host_permissions.push(...process.env.EXTENSION_TEST_HOSTS.split(','));
await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
console.log(`Extension${store ? ' for the store' : ''} built in ${out}`);
