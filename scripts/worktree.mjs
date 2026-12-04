#!/usr/bin/env node
// Gestione dei worktree di feature (development.md §2, D011).
//
//   pnpm wt:new <nome> [--type feat|fix|docs|chore] [--base main]
//   pnpm wt:rm  <nome> [--type feat] [--delete-branch]
//   pnpm wt:list
//
// Ogni worktree vive in ../<repo>-wt/<type>-<nome>, sul branch <type>/<nome>,
// con porte dedicate in .env.local (WEB_PORT, API_PORT) per lavorare in parallelo.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  DEFAULT_API_PORT,
  DEFAULT_WEB_PORT,
  git,
  isPortFree,
  pnpmCommand,
  readEnvFile,
} from "./lib.mjs";

const TYPES = ["feat", "fix", "docs", "chore"];
const PORT_STEP = 10;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    type: { type: "string", default: "feat" },
    base: { type: "string", default: "main" },
    "delete-branch": { type: "boolean", default: false },
    "skip-install": { type: "boolean", default: false },
  },
});
const [command, name] = positionals;

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

/** Elenco dei worktree: [{ path, branch }], il primo è il checkout principale. */
function worktrees() {
  const out = git(["worktree", "list", "--porcelain"], process.cwd());
  return out
    .split(/\r?\n\r?\n+/)
    .map((block) => {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
      return path ? { path, branch } : null;
    })
    .filter(Boolean);
}

function layout(type, slug) {
  const main = worktrees()[0].path;
  const root = join(dirname(main), `${basename(main)}-wt`);
  return { main, root, dir: join(root, `${type}-${slug}`), branch: `${type}/${slug}` };
}

async function freePorts() {
  const used = new Set();
  for (const wt of worktrees()) {
    const env = readEnvFile(wt.path);
    if (env.WEB_PORT) used.add(Number(env.WEB_PORT));
    if (env.API_PORT) used.add(Number(env.API_PORT));
  }
  for (let slot = 1; slot < 100; slot++) {
    const web = DEFAULT_WEB_PORT + slot * PORT_STEP;
    const api = DEFAULT_API_PORT + slot * PORT_STEP;
    // anche web+1000 è riservata: la usa Playwright (apps/web/playwright.config.ts)
    const candidates = [web, api, web + 1000];
    if (candidates.some((p) => used.has(p))) continue;
    if ((await Promise.all(candidates.map(isPortFree))).every(Boolean)) return { web, api };
  }
  fail("nessuna coppia di porte libera trovata");
}

function run(label, cmd, cwd) {
  console.log(`\n▶ ${label}`);
  const res = spawnSync(cmd, { cwd, stdio: "inherit", shell: true });
  if (res.status !== 0) fail(`${label} fallito`);
}

async function create() {
  if (!name) fail("Uso: pnpm wt:new <nome> [--type feat|fix|docs|chore] [--base main]");
  if (!TYPES.includes(values.type)) fail(`--type deve essere uno tra: ${TYPES.join(", ")}`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) fail("il nome usa solo minuscole, cifre e trattini");

  const { root, dir, branch } = layout(values.type, name);
  if (existsSync(dir)) fail(`esiste già ${dir}`);

  console.log(`▶ Worktree ${dir} sul branch ${branch} (da ${values.base})`);
  git(["worktree", "add", dir, "-b", branch, values.base], process.cwd());

  const ports = await freePorts();
  writeFileSync(
    join(dir, ".env.local"),
    `# Porte di questo worktree (scripts/worktree.mjs)\nWEB_PORT=${ports.web}\nAPI_PORT=${ports.api}\n`,
  );

  if (!values["skip-install"]) {
    run("Dipendenze TypeScript", `${pnpmCommand()} install --frozen-lockfile`, dir);
    run("Dipendenze Python", "uv --directory backend sync --frozen", dir);
  }

  console.log(`\n✔ Pronto: ${dir}`);
  console.log(`  branch ${branch} · PWA http://127.0.0.1:${ports.web} · backend :${ports.api}`);
  console.log(`  cartella dei worktree: ${root}`);
}

function remove() {
  if (!name) fail("Uso: pnpm wt:rm <nome> [--type feat] [--delete-branch]");
  const byDir = layout(values.type, name);
  const norm = (p) =>
    process.platform === "win32" ? p.replace(/\\/g, "/").toLowerCase() : p.replace(/\\/g, "/");
  const match =
    worktrees().find((w) => norm(w.path) === norm(byDir.dir)) ??
    worktrees().find((w) => w.branch === name || w.branch === byDir.branch);
  if (!match) fail(`nessun worktree per "${name}"`);
  if (norm(match.path) === norm(worktrees()[0].path)) fail("non rimuovo il checkout principale");

  git(["worktree", "remove", match.path], process.cwd());
  console.log(`✔ Rimosso ${match.path}`);
  if (values["delete-branch"] && match.branch) {
    // -d (non -D): git rifiuta se il branch non è stato integrato.
    git(["branch", "-d", match.branch], process.cwd());
    console.log(`✔ Branch ${match.branch} eliminato`);
  }
}

function list() {
  for (const wt of worktrees()) {
    const env = readEnvFile(wt.path);
    const ports = env.WEB_PORT ? `web ${env.WEB_PORT} · api ${env.API_PORT}` : "porte predefinite";
    console.log(`${wt.branch ?? "(detached)"}\t${ports}\t${wt.path}`);
  }
}

if (command === "new") await create();
else if (command === "rm") remove();
else if (command === "list") list();
else fail("Comandi: new <nome>, rm <nome>, list");
