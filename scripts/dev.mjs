#!/usr/bin/env node
// `pnpm dev`: PWA (Vite) e backend (uvicorn) sulle porte del worktree corrente (.env.local).
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { worktreePorts } from "./lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const ports = worktreePorts(root);
const env = { ...process.env, WEB_PORT: String(ports.web), API_PORT: String(ports.api) };

const procs = [
  {
    label: "web",
    cmd: process.execPath,
    args: [join(root, "apps/web/node_modules/vite/bin/vite.js")],
    cwd: join(root, "apps/web"),
  },
  {
    label: "api",
    cmd: "uv",
    args: [
      "--directory",
      "backend",
      "run",
      "uvicorn",
      "app.main:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(ports.api),
      "--reload",
    ],
    cwd: root,
  },
];

console.log(`PWA     http://127.0.0.1:${ports.web}`);
console.log(`Backend http://127.0.0.1:${ports.api}/api/health\n`);

const children = procs.map(({ label, cmd, args, cwd }) => {
  const child = spawn(cmd, args, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = (chunk) =>
    chunk
      .toString()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => `[${label}] ${l}`)
      .join("\n");
  child.stdout.on("data", (c) => console.log(prefix(c)));
  child.stderr.on("data", (c) => console.error(prefix(c)));
  child.on("error", (err) => {
    console.error(`[${label}] errore avvio: ${err.message}`);
    shutdown(1);
  });
  child.on("exit", (code) => {
    console.log(`[${label}] terminato (${code})`);
    shutdown(code ?? 0);
  });
  return child;
});

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.exitCode !== null || c.pid === undefined) continue;
    // Termina l'intero albero di processi (es. il reloader di uvicorn).
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(c.pid), "/T", "/F"]);
    } else {
      try {
        process.kill(-c.pid, "SIGTERM");
      } catch {
        c.kill("SIGTERM");
      }
    }
  }
  process.exitCode = code;
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
