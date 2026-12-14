/* eslint-disable no-console -- a build script; its output is the report */
/** Bundles the extension into dist/ (load it in Chrome with "Load unpacked"). */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(root, 'src/background.ts'), join(root, 'src/sidepanel.ts')],
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: process.env.NODE_ENV === 'production',
  sourcemap: process.env.NODE_ENV === 'production' ? false : 'linked',
  logLevel: 'warning',
});
await cp(join(root, 'static'), out, { recursive: true });
// Test builds only: let the extension reach a local API without a permission prompt.
if (process.env.EXTENSION_TEST_HOSTS) {
  const manifestPath = join(out, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions.push(...process.env.EXTENSION_TEST_HOSTS.split(','));
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}
console.log(`Extension built in ${out}`);
