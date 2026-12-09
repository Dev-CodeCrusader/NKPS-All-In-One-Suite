// One-time setup: make the key pair that signs agent releases.
//   pnpm --filter @nkps/agent keygen
// 1. Put the PUBLIC key in agent/release-public-key.txt and commit it (it is built into every agent).
// 2. Put the PRIVATE key in the GitHub secret AGENT_SIGNING_KEY. Keep a copy somewhere safe: without it no update can be signed.
import { generateSigningKeys } from './release-lib';

const { publicKey, privateKeyPem } = generateSigningKeys();
console.log('PUBLIC KEY (commit this in agent/release-public-key.txt):\n' + publicKey + '\n');
console.log('PRIVATE KEY (store as the GitHub secret AGENT_SIGNING_KEY; never commit it):\n' + privateKeyPem);
