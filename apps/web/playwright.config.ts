import { existsSync, readFileSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

/** WEB_PORT da `.env.local` nella radice del worktree, se presente. */
function worktreeWebPort(): number | undefined {
  const file = new URL("../../.env.local", import.meta.url);
  if (!existsSync(file)) return undefined;
  const m = /^\s*WEB_PORT\s*=\s*(\d+)/m.exec(readFileSync(file, "utf8"));
  return m ? Number(m[1]) : undefined;
}

// Test E2E sulla build di produzione (vite preview), così si verifica anche la PWA.
// Porta separata da `pnpm dev` per non scontrarsi con il server di sviluppo del worktree.
const webPort = Number(process.env.WEB_PORT ?? worktreeWebPort() ?? 5173);
const port = Number(process.env.E2E_PORT ?? webPort + 1000);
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
