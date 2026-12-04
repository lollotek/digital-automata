#!/usr/bin/env node
// Hook PostToolUse di Claude Code (.claude/settings.json): formatta il file appena scritto.
// Non blocca mai: se il formatter fallisce, l'errore emergerà comunque in `pnpm check`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

let input = "";
for await (const chunk of process.stdin) input += chunk;

let file;
try {
  file = JSON.parse(input)?.tool_input?.file_path;
} catch {
  process.exit(0);
}
if (!file) process.exit(0);
const abs = resolve(root, file);
if (!existsSync(abs)) process.exit(0);

const rel = relative(root, abs);
if (rel.startsWith("..") || isAbsolute(rel)) process.exit(0); // fuori dal repository

if (/\.(m?[jt]sx?|cjs|jsonc?|css)$/.test(abs) && !/[\\/]generated[\\/]/.test(abs)) {
  const biome = join(root, "node_modules/@biomejs/biome/bin/biome");
  spawnSync(process.execPath, [biome, "format", "--write", abs], { cwd: root, stdio: "ignore" });
} else if (/\.py$/.test(abs) && rel.replace(/\\/g, "/").startsWith("backend/")) {
  spawnSync("uv", ["--directory", "backend", "run", "ruff", "format", abs], {
    cwd: root,
    stdio: "ignore",
  });
}
process.exit(0);
