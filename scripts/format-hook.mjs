#!/usr/bin/env node
// Hook PostToolUse di Claude Code (.claude/settings.json): formatta il file appena scritto.
// Non blocca mai: se il formatter fallisce, l'errore emergerà comunque in `pnpm check`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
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
if (!file || !existsSync(file)) process.exit(0);

const rel = relative(root, file);
if (rel.startsWith("..")) process.exit(0); // fuori dal repository

if (/\.(m?[jt]sx?|cjs|jsonc?|css)$/.test(file) && !/[\\/]generated[\\/]/.test(file)) {
  const biome = join(root, "node_modules/@biomejs/biome/bin/biome");
  spawnSync(process.execPath, [biome, "format", "--write", file], { cwd: root, stdio: "ignore" });
} else if (/\.py$/.test(file) && rel.replace(/\\/g, "/").startsWith("backend/")) {
  spawnSync("uv", ["--directory", "backend", "run", "ruff", "format", file], {
    cwd: root,
    stdio: "ignore",
  });
}
process.exit(0);
