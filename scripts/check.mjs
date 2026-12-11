#!/usr/bin/env node
// `pnpm check`: lint, typecheck, test TS e controlli Python, in sequenza.
// Usa i tool locali (eseguiti con node, senza shell) e `uv`: non richiede `pnpm` nel PATH.
//   node scripts/check.mjs       tutto
//   node scripts/check.mjs ts    solo TypeScript
//   node scripts/check.mjs py    solo Python
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Entry point JS dei tool locali. */
const JS_BINS = {
  biome: "node_modules/@biomejs/biome/bin/biome",
  tsc: "node_modules/typescript/bin/tsc",
  vitest: "node_modules/vitest/vitest.mjs",
};
const node = (name, args) => [process.execPath, [join(root, JS_BINS[name]), ...args]];
const uv = (args) => ["uv", ["--directory", "backend", "run", ...args]];

/**
 * Progetti TS: il tsconfig.json di ogni pacchetto (packages/* e apps/*) e, se c'è,
 * un tsconfig.node.json per le parti che usano Node (CLI, test).
 */
function tsProjects() {
  const out = [];
  for (const group of ["packages", "apps"]) {
    const dir = join(root, group);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      for (const config of ["tsconfig.json", "tsconfig.node.json"]) {
        if (existsSync(join(dir, name, config))) out.push(`${group}/${name}/${config}`);
      }
    }
  }
  return out;
}

const steps = [
  { group: "ts", label: "Biome (format + lint)", cmd: node("biome", ["ci", "."]) },
  ...tsProjects().map((p) => ({
    group: "ts",
    label: `Typecheck ${p}`,
    cmd: node("tsc", ["--noEmit", "-p", p]),
  })),
  { group: "ts", label: "Test TS (Vitest)", cmd: node("vitest", ["run"]) },
  { group: "py", label: "Ruff lint", cmd: uv(["ruff", "check", ".", "../blender"]) },
  { group: "py", label: "Ruff format", cmd: uv(["ruff", "format", "--check", ".", "../blender"]) },
  {
    group: "py",
    label: "Test Python (pytest)",
    cmd: uv(["pytest", "-q", "tests", "../blender/tests"]),
  },
];

const only = process.argv[2];
for (const { group, label, cmd } of steps) {
  if (only && only !== group) continue;
  console.log(`\n▶ ${label}`);
  const [exe, args] = cmd;
  const res = spawnSync(exe, args, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    console.error(`\n✖ ${label} fallito (${res.error?.message ?? `exit ${res.status}`})`);
    process.exit(res.status || 1);
  }
}
console.log("\n✔ check completato");
