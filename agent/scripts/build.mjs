// Bundles the agent into two plain files: launcher.cjs (what the service runs) and agent.js (the release).
// Usage: node scripts/build.mjs  ->  dist/launcher.cjs, dist/release/agent.js, dist/release/package.json
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const keyFile = join(root, 'release-public-key.txt');
// AGENT_UPDATE_PUBLIC_KEY overrides the file (used by the end-to-end test to build with a throwaway key).
const key = (
  process.env.AGENT_UPDATE_PUBLIC_KEY ?? (existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : '')
).trim();
const validKey = /^[A-Za-z0-9+/]{43}=$/.test(key); // 32 raw bytes as base64
if (!validKey)
  console.warn('No release public key in agent/release-public-key.txt: this build will not install updates.');

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
  define: {
    __AGENT_VERSION__: JSON.stringify(pkg.version),
    __UPDATE_PUBLIC_KEY__: JSON.stringify(validKey ? key : ''),
  },
};
mkdirSync(join(root, 'dist/release'), { recursive: true });
await build({
  ...common,
  entryPoints: [join(root, 'src/cli.ts')],
  outfile: join(root, 'dist/release/agent.js'),
});
await build({
  ...common,
  entryPoints: [join(root, 'src/launcher.ts')],
  outfile: join(root, 'dist/launcher.cjs'),
});
// Release folders sit outside any package.json, but say so explicitly so .js is always read as CommonJS.
writeFileSync(
  join(root, 'dist/release/package.json'),
  JSON.stringify({ name: 'nkps-agent-release', version: pkg.version, type: 'commonjs' }),
);
console.log(`built agent ${pkg.version}`);
