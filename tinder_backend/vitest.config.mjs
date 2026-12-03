import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./tests/setup.mjs"],
    include: ["tests/**/*.test.{js,mjs}"],
    testTimeout: 30000,
    hookTimeout: 120000,
    fileParallelism: false,
  },
});
