import { defineConfig } from "vitest/config";

// Test unitari e di proprietà di tutto il monorepo (development.md §3).
// I test E2E della PWA girano con Playwright (`pnpm test:e2e`).
export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/src/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
