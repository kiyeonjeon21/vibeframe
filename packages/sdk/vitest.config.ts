import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Vitest no longer skips build output by itself.
    exclude: [...configDefaults.exclude, "dist/**"],
    // No test may read a real provider key: see the setup file.
    setupFiles: ["../../scripts/vitest-hermetic-env.mts"],
    // Every test talks to a runtime started as its own OS process.
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
