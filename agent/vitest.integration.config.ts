import { defineConfig } from 'vitest/config';

// Needs real PostgreSQL and PostgREST: run with scripts/db/integration.sh
export default defineConfig({
  test: {
    include: ['test/**/*.itest.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false, // the files share one database
  },
});
