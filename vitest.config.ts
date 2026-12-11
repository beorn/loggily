import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    pool: "forks",
    // Shared fleet host cap: an uncapped standalone run spawns 31 forks (#44009); CLI --maxWorkers still wins.
    maxWorkers: 2,
    teardownTimeout: 3000,
    hookTimeout: 10000,
  },
})
