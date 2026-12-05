import { defineConfig } from 'vitest/config';

// Integration tests need a running PostgREST: run them with scripts/db/integration.sh
export default defineConfig({
  test: { include: ['src/**/*.itest.ts'], environment: 'node', testTimeout: 30_000, hookTimeout: 30_000 },
});
