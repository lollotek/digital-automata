import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const tsx = join(root, "node_modules/tsx/dist/cli.mjs");
const cli = join(root, "packages/core/src/cli.ts");

function runCli(args: string[]) {
  return spawnSync(process.execPath, [tsx, cli, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("CLI `pnpm validate`", () => {
  it("exit 0 sui fixture validi e output JSON strutturato con --json", () => {
    const res = runCli([
      "fixtures/pedestal_head_and_leg.automa.json",
      "fixtures/wall_bevel_and_linkages.automa.json",
      "--json",
    ]);
    expect(res.status).toBe(0);
    const reports = JSON.parse(res.stdout) as {
      file: string;
      valid: boolean;
      schemaVersion: string;
    }[];
    expect(reports).toHaveLength(2);
    expect(reports.every((r) => r.valid && r.schemaVersion === "0.6.0")).toBe(true);
  });

  it("exit 2 senza file o con opzione sconosciuta", () => {
    expect(runCli([]).status).toBe(2);
    expect(runCli(["--unknown", "fixtures/pedestal_head_and_leg.automa.json"]).status).toBe(2);
  });

  it("exit 1 per file mancante, JSON malformato o progetto non valido", () => {
    const dir = mkdtempSync(join(tmpdir(), "da-cli-test-"));
    try {
      const badJson = join(dir, "bad.automa.json");
      const badDoc = join(dir, "invalid.automa.json");
      writeFileSync(badJson, "{not valid json");
      writeFileSync(badDoc, JSON.stringify({ schema_version: "0.6.0", meta: {} }));

      expect(runCli([join(dir, "missing.automa.json")]).status).toBe(1);
      expect(runCli([badJson, "--json"]).status).toBe(1);

      const inv = runCli([badDoc, "--json"]);
      expect(inv.status).toBe(1);
      const [report] = JSON.parse(inv.stdout) as { valid: boolean; issues: unknown[] }[];
      expect(report?.valid).toBe(false);
      expect(report?.issues.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rifiuta una destinazione del report che è un progetto automa.json (exit 2)", () => {
    const target = "fixtures/wall_bevel_and_linkages.automa.json";
    const before = readFileSync(join(root, target), "utf8");
    const res = runCli(["fixtures/pedestal_head_and_leg.automa.json", "--report", target]);
    expect(res.status).toBe(2);
    expect(readFileSync(join(root, target), "utf8")).toBe(before);
    const self = runCli([
      "fixtures/pedestal_head_and_leg.automa.json",
      "--report=fixtures/pedestal_head_and_leg.automa.json",
    ]);
    expect(self.status).toBe(2);
  });

  it("scrive automa.report.json con --report e segnala i fixture negativi con exit 1", () => {
    const dir = mkdtempSync(join(tmpdir(), "da-cli-report-"));
    try {
      const outPath = join(dir, "automa.report.json");
      const res = runCli([
        "fixtures/invalid/rod_outside_exit_port.automa.json",
        "--report",
        outPath,
      ]);
      expect(res.status).toBe(1);
      const written = JSON.parse(readFileSync(outPath, "utf8")) as {
        report_version: number;
        valid: boolean;
        summary: { volume_violations: number };
        issues: { code: string; theta_deg?: number }[];
      };
      expect(written.report_version).toBe(1);
      expect(written.valid).toBe(false);
      expect(written.summary.volume_violations).toBeGreaterThan(0);
      expect(written.issues.some((i) => i.code === "exit_port_violation")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
