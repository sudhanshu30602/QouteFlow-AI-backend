import { defineConfig } from "vitest/config";

// Each test starts its own in-memory Postgres, which is slow when all files start at once.
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 20_000 } });
