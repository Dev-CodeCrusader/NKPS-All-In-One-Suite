// The public half of the release signing key, put in at build time from agent/release-public-key.txt.
// Without it (a development build) the agent never installs updates.
declare const __UPDATE_PUBLIC_KEY__: string | undefined;
export const UPDATE_PUBLIC_KEY: string | null =
  typeof __UPDATE_PUBLIC_KEY__ === 'string' && __UPDATE_PUBLIC_KEY__.length > 0
    ? __UPDATE_PUBLIC_KEY__
    : null;
