import { defineConfig } from "vitest/config";

// PGlite boots a full Postgres per test; give hooks headroom on loaded machines.
export default defineConfig({ test: { hookTimeout: 30_000, testTimeout: 30_000 } });
