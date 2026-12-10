// Packs the built agent for publishing. Run after `pnpm --filter @nkps/agent build`.
//   AGENT_SIGNING_KEY="$(cat private.pem)" tsx scripts/release.ts --out dist/publish [--runtime-dir DIR]
// Output in --out:
//   nkps-agent-app-<version>.zip   the auto-update package (agent.js)
//   latest.json + latest.json.sig  the signed manifest the agents look for
//   nkps-agent-<version>-win-x64.zip   (only with --runtime-dir) the first-install bundle: node.exe, winsw.exe, launcher, scripts
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { makeAppZip, makeManifest, signBytes } from './release-lib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const out = arg('--out') ?? join(root, 'dist/publish');
const runtimeDir = arg('--runtime-dir');
const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;
const key = process.env.AGENT_SIGNING_KEY;
if (!key)
  throw new Error(
    'Set AGENT_SIGNING_KEY to the private signing key (see: pnpm --filter @nkps/agent keygen).',
  );

const agentJs = readFileSync(join(root, 'dist/release/agent.js'));
const pkgJson = readFileSync(join(root, 'dist/release/package.json'));
mkdirSync(out, { recursive: true });

const zip = makeAppZip({ 'agent.js': agentJs, 'package.json': pkgJson });
const { name, json } = makeManifest(version, zip);
writeFileSync(join(out, name), zip);
const manifestBytes = Buffer.from(json, 'utf8');
writeFileSync(join(out, 'latest.json'), manifestBytes);
writeFileSync(join(out, 'latest.json.sig'), signBytes(key, manifestBytes));
console.log(`signed release ${version}: ${name} (${zip.length} bytes)`);

if (runtimeDir) {
  const need = ['node.exe', 'winsw.exe'].map((f) => join(runtimeDir, f));
  for (const f of need) if (!existsSync(f)) throw new Error(`Missing ${f}`);
  const win = join(root, 'windows');
  const files: Record<string, Uint8Array> = {
    'NKPS-Agent/runtime/node.exe': readFileSync(need[0] as string),
    'NKPS-Agent/runtime/winsw.exe': readFileSync(need[1] as string),
    'NKPS-Agent/launcher.cjs': readFileSync(join(root, 'dist/launcher.cjs')),
    [`NKPS-Agent/releases/${version}/agent.js`]: agentJs,
    [`NKPS-Agent/releases/${version}/package.json`]: pkgJson,
    'NKPS-Agent/install.ps1': readFileSync(join(win, 'install.ps1')),
    'NKPS-Agent/uninstall.ps1': readFileSync(join(win, 'uninstall.ps1')),
    'NKPS-Agent/check-ports.ps1': readFileSync(join(win, 'check-ports.ps1')),
    'NKPS-Agent/check-service.ps1': readFileSync(join(win, 'check-service.ps1')),
    'NKPS-Agent/nkps-agent.xml': readFileSync(join(win, 'nkps-agent.xml')),
    'NKPS-Agent/README.txt': readFileSync(join(win, 'README.txt')),
  };
  writeFileSync(join(out, `nkps-agent-${version}-win-x64.zip`), zipSync(files, { level: 6 }));
  console.log('install bundle written');
}
