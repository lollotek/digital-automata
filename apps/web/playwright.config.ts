import { defineConfig, devices } from "@playwright/test";

// Test E2E sulla build di produzione (vite preview), così si verifica anche la PWA.
// Porta separata da `pnpm dev` per non scontrarsi con il server di sviluppo del worktree.
const port = Number(process.env.E2E_PORT ?? Number(process.env.WEB_PORT ?? 5173) + 1000);
const vite = "node node_modules/vite/bin/vite.js";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `${vite} build && ${vite} preview --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
