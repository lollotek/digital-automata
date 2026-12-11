import { existsSync, readFileSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

/** Legge `WEB_PORT` o `API_PORT` da `.env.local` nella radice del worktree, se presente. */
function worktreeEnvPort(name: "WEB_PORT" | "API_PORT"): number | undefined {
  const file = new URL("../../.env.local", import.meta.url);
  if (!existsSync(file)) return undefined;
  const re = new RegExp(`^\\s*${name}\\s*=\\s*(\\d+)`, "m");
  const m = re.exec(readFileSync(file, "utf8"));
  return m ? Number(m[1]) : undefined;
}

// Test E2E sulla build di produzione (vite preview) + backend FastAPI reale (M7).
// Porte separate da `pnpm dev` per la PWA (`WEB_PORT + 1000`); il backend usa `API_PORT`.
const webPort = Number(process.env.WEB_PORT ?? worktreeEnvPort("WEB_PORT") ?? 5173);
const apiPort = Number(process.env.API_PORT ?? worktreeEnvPort("API_PORT") ?? 8765);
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
  webServer: [
    {
      command: `${vite} build && ${vite} preview --port ${port} --strictPort`,
      url: `http://127.0.0.1:${port}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: `uv --directory ../../backend run uvicorn app.main:app --host 127.0.0.1 --port ${apiPort}`,
      url: `http://127.0.0.1:${apiPort}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        WEB_PORT: String(webPort),
        API_PORT: String(apiPort),
      },
    },
  ],
});
