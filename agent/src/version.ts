// Replaced at build time (scripts/build.mjs) with the version in agent/package.json.
declare const __AGENT_VERSION__: string | undefined;
export const VERSION: string = typeof __AGENT_VERSION__ === 'string' ? __AGENT_VERSION__ : '0.0.0-dev';

/** Exit code that means "a new version is staged, start me again". The service manager restarts on any non-zero exit. */
export const UPDATE_EXIT_CODE = 75;
