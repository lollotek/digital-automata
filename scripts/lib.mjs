// Utility condivise dagli script di sviluppo (nessuna dipendenza esterna).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

export const DEFAULT_WEB_PORT = 5173;
export const DEFAULT_API_PORT = 8765;

/** Legge `.env.local` (KEY=VALUE, righe # ignorate) dalla cartella indicata. */
export function readEnvFile(dir, file = ".env.local") {
  const path = join(dir, file);
  if (!existsSync(path)) return {};
  const env = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith("#")) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

/** Porte del worktree. Precedenza: variabili d'ambiente, poi `.env.local`, poi predefinite. */
export function worktreePorts(dir) {
  const env = { ...readEnvFile(dir), ...pick(process.env, ["WEB_PORT", "API_PORT"]) };
  return {
    web: Number(env.WEB_PORT ?? DEFAULT_WEB_PORT),
    api: Number(env.API_PORT ?? DEFAULT_API_PORT),
  };
}

function pick(obj, keys) {
  return Object.fromEntries(keys.filter((k) => obj[k]).map((k) => [k, obj[k]]));
}

/** true se la porta TCP è libera su 127.0.0.1. */
export function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

/** Esegue git e restituisce stdout; esce con errore se fallisce. */
export function git(args, cwd) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} fallito:\n${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

/** Comando pnpm: quello nel PATH se c'è, altrimenti tramite corepack (incluso in Node). */
export function pnpmCommand() {
  const probe = spawnSync("pnpm --version", { shell: true, encoding: "utf8" });
  return probe.status === 0 ? "pnpm" : "corepack pnpm";
}
