// Building and signing a release. Used by scripts/release.ts (the real thing) and by the tests.
import { createPrivateKey, sign, generateKeyPairSync } from 'node:crypto';
import { zipSync } from 'fflate';
import { sha256Hex, type Manifest } from '../src/update/manifest';

export type ReleaseFiles = Record<string, Uint8Array | string>;

const bytes = (v: Uint8Array | string) => (typeof v === 'string' ? new TextEncoder().encode(v) : v);

/** The small auto-update package: the agent bundle and nothing else. */
export function makeAppZip(files: ReleaseFiles): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, bytes(data)])), {
    level: 9,
    mtime: new Date('2026-01-01'),
  });
}

export function makeManifest(
  version: string,
  zip: Uint8Array,
  releasedAt = new Date(),
): { name: string; manifest: Manifest; json: string } {
  const name = `nkps-agent-app-${version}.zip`;
  const manifest: Manifest = {
    format: 1,
    version,
    released_at: releasedAt.toISOString(),
    package: { name, sha256: sha256Hex(zip), size: zip.length },
  };
  return { name, manifest, json: JSON.stringify(manifest, null, 2) + '\n' };
}

/** Ed25519 signature over the exact bytes of latest.json, base64. The private key is a PKCS#8 PEM. */
export function signBytes(privateKeyPem: string, data: Uint8Array): string {
  return sign(null, data, createPrivateKey(privateKeyPem)).toString('base64');
}

/** A fresh key pair: `publicKey` is base64 of the raw 32 bytes (what the agent embeds), `privateKeyPem` goes in a secret. */
export function generateSigningKeys(): { publicKey: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  return {
    publicKey: Buffer.from(spki.subarray(spki.length - 32)).toString('base64'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}
