#!/usr/bin/env node
// `pnpm check`: lint, typecheck, test TS e controlli Python, in sequenza.
// Usa i binari locali (node_modules/.bin, uv) e non richiede `pnpm` nel PATH.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const bin = (name) =>
  join(root, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);

/** Pacchetti TS con un tsconfig.json (packages/* e apps/*). */
function tsProjects() {
  const out = [];
  for (const group of ["packages", "apps"]) {
    const dir = join(root, group);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (existsSync(join(dir, name, "tsconfig.json"))) out.push(join(dir, name));
    }
  }
  return out;
}

const steps = [
  ["Biome (format + lint)", bin("biome"), ["ci", "."]],
  ...tsProjects().map((p) => [
    `Typecheck ${p.slice(root.length)}`,
    bin("tsc"),
    ["--noEmit", "-p", p],
  ]),
  ["Test TS (Vitest)", bin("vitest"), ["run"]],
  ["Ruff lint", "uv", ["--directory", "backend", "run", "ruff", "check", "."]],
  ["Ruff format", "uv", ["--directory", "backend", "run", "ruff", "format", "--check", "."]],
  ["Test Python (pytest)", "uv", ["--directory", "backend", "run", "pytest", "-q"]],
];

const only = process.argv[2]; // es. `node scripts/check.mjs py`
for (const [label, cmd, args] of steps) {
  if (only === "py" && !["uv"].includes(cmd)) continue;
  if (only === "ts" && cmd === "uv") continue;
  console.log(`\n▶ ${label}`);
  const res = spawnSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    console.error(`\n✖ ${label} fallito (exit ${res.status ?? res.error?.message})`);
    process.exit(res.status || 1);
  }
}
console.log("\n✔ check completato");
