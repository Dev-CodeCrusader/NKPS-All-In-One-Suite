import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { isVersion } from './semver';

/**
 * What a release publishes: latest.json (this file's shape) plus latest.json.sig, an Ed25519 signature over the
 * exact bytes of latest.json. The package's SHA-256 is inside the signed file, so a swapped package is caught.
 */
export type Manifest = {
  format: 1;
  version: string;
  released_at: string;
  package: { name: string; sha256: string; size: number };
};

export class UpdateRejected extends Error {
  override name = 'UpdateRejected';
}

// A raw 32-byte Ed25519 public key becomes a usable key by adding this fixed DER header (RFC 8410).
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** The public key is shipped inside the agent as base64 of the raw 32 bytes. */
export function publicKeyFromBase64(b64: string): KeyObject {
  const raw = Buffer.from(b64.trim(), 'base64');
  if (raw.length !== 32) throw new UpdateRejected('The update key is not a valid Ed25519 public key.');
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function verifySignature(data: Uint8Array, signatureB64: string, key: KeyObject): boolean {
  const sig = Buffer.from(signatureB64.trim(), 'base64');
  if (sig.length !== 64) return false;
  try {
    return verify(null, data, key, sig);
  } catch {
    return false;
  }
}

export const sha256Hex = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.zip$/;

/** Checks the signature first, and only then reads the contents. Throws UpdateRejected with a plain reason. */
export function readManifest(bytes: Uint8Array, signatureB64: string, key: KeyObject): Manifest {
  if (!verifySignature(bytes, signatureB64, key))
    throw new UpdateRejected('The release signature is not valid.');
  let m: Partial<Manifest>;
  try {
    m = JSON.parse(Buffer.from(bytes).toString('utf8')) as Partial<Manifest>;
  } catch {
    throw new UpdateRejected('The release manifest is not readable.');
  }
  const p = m.package;
  if (
    m.format !== 1 ||
    !isVersion(m.version) ||
    !p ||
    typeof p.name !== 'string' ||
    !SAFE_NAME.test(p.name)
  ) {
    throw new UpdateRejected('The release manifest is not in the expected format.');
  }
  if (
    typeof p.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(p.sha256) ||
    !Number.isInteger(p.size) ||
    p.size < 1
  ) {
    throw new UpdateRejected('The release manifest is not in the expected format.');
  }
  return m as Manifest;
}
