import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/local-db.setup.ts"],
    // The database tests share one local database. The changelog triggers lock the changelog until
    // a transaction ends, so test files that run side by side can deadlock.
    fileParallelism: false,
  },
});
