#!/usr/bin/env node
// Esegue la verifica end-to-end M8 su Blender reale (leggendo BLENDER_PATH da .env.local o ENV):
// 1. genera i payload JSON di `pedestal_head_and_leg` (v1) e `pedestal_head_and_leg_reimport` (v2);
// 2. costruisce i due pacchetti `.zip` reali via `backend/` (`export_blender_bundle_zip`);
// 3. esegue `blender --background --python blender/scripts/verify_m8_scenario.py` e salva `.blend` + report.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function readEnvLocal(key) {
  if (process.env[key]) return process.env[key];
  const envFile = join(root, ".env.local");
  if (!existsSync(envFile)) return null;
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq).trim() === key) {
      return trimmed
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

function run(cmd, args, label) {
  console.log(`\n▶ ${label}`);
  const res = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    console.error(`\n✖ ${label} fallito (${res.error?.message ?? `exit ${res.status}`})`);
    process.exit(res.status || 1);
  }
}

const blenderExe = readEnvLocal("BLENDER_PATH") || "blender";
const outDir = join(root, "exports", "m8-verify");
mkdirSync(outDir, { recursive: true });

const payloadV1 = join(outDir, "v1_payload.json");
const payloadV2 = join(outDir, "v2_payload.json");
const pkgV1 = join(outDir, "pedestal_v1_blender.zip");
const pkgV2 = join(outDir, "pedestal_v2_blender.zip");
const blendOut = join(outDir, "pedestal_reimported.blend");

const tsxBin = join(root, "node_modules/tsx/dist/cli.mjs");
run(
  process.execPath,
  [
    tsxBin,
    "packages/fabrication/cli/export-blender.ts",
    "fixtures/pedestal_head_and_leg.automa.json",
    "--payload",
    payloadV1,
  ],
  "Generazione payload Blender v1",
);
run(
  process.execPath,
  [
    tsxBin,
    "packages/fabrication/cli/export-blender.ts",
    "fixtures/pedestal_head_and_leg_reimport.automa.json",
    "--payload",
    payloadV2,
  ],
  "Generazione payload Blender v2",
);

const pyBuild = [
  "import json, sys",
  "from pathlib import Path",
  "from app.cad.export import export_blender_bundle_zip",
  "from app.models import BlenderBundleRequest",
  "for src, dst in ((sys.argv[1], sys.argv[2]), (sys.argv[3], sys.argv[4])):",
  "    req = BlenderBundleRequest.model_validate(json.loads(Path(src).read_text(encoding='utf-8')))",
  "    data = export_blender_bundle_zip(req.ir, req.manifest, req.automa)",
  "    Path(dst).write_bytes(data)",
  "    print(f'Creato {dst} ({len(data)} byte)')",
].join("\n");

run(
  "uv",
  ["--directory", "backend", "run", "python", "-c", pyBuild, payloadV1, pkgV1, payloadV2, pkgV2],
  "Generazione pacchetti .zip via backend (build123d)",
);

run(
  blenderExe,
  [
    "--background",
    "--python-exit-code",
    "1",
    "--python",
    join(root, "blender/scripts/verify_m8_scenario.py"),
    "--",
    "--pkg-v1",
    pkgV1,
    "--pkg-v2",
    pkgV2,
    "--save-blend",
    blendOut,
    "--report-dir",
    outDir,
  ],
  `Verifica scenario M8 su Blender (${blenderExe})`,
);

const m9PatchOut = join(outDir, "pedestal_from_blender.patch.json");
const m9PatchedAutoma = join(outDir, "pedestal_patched.automa.json");
const m9BlendOut = join(outDir, "pedestal_m9_animated.blend");

run(
  blenderExe,
  [
    "--background",
    "--python-exit-code",
    "1",
    "--python",
    join(root, "blender/scripts/verify_m9_roundtrip.py"),
    "--",
    "--pkg",
    pkgV1,
    "--patch-out",
    m9PatchOut,
    "--save-blend",
    m9BlendOut,
  ],
  `Verifica scenario M9 (animazione completa + export patch) su Blender (${blenderExe})`,
);

run(
  process.execPath,
  [
    tsxBin,
    "packages/core/src/patch-cli.ts",
    "fixtures/pedestal_head_and_leg.automa.json",
    m9PatchOut,
    "--out",
    m9PatchedAutoma,
  ],
  "Applicazione patch esportata da Blender tramite CLI (pnpm apply-patch)",
);

console.log(`\n✔ Verifica M8 + M9 completata! Scene salvate in: ${outDir}`);
