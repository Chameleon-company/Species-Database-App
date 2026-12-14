import { defineConfig } from "vitest/config";

/**
 * SDA-B02 contract tests. They call a running API over HTTP, so they skip the
 * local-database setup that the unit tests in vitest.config.ts use.
 *
 * Run from apps/api, with the API you want to check:
 *   CONTRACT_BASE_URL=http://localhost:5000 pnpm exec vitest run --config vitest.contract.config.ts   (Flask)
 *   CONTRACT_BASE_URL=http://localhost:3000 pnpm exec vitest run --config vitest.contract.config.ts   (Hono)
 */
export default defineConfig({
  test: { include: ["test/contract/**/*.contract.ts"], fileParallelism: false },
});
