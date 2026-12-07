/**
 * Report del core sul documento aperto, ricalcolato a ogni modifica.
 * Nel browser il calcolo gira in un Web Worker (deduplicato per `requestId`);
 * in ambiente test senza `Worker` ripiega sul calcolo sincrono.
 */
import { type AnalyzeOptions, analyzeProject, type Diagnostic, type ProjectReport } from "@da/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSettings } from "../settings/store";
import type { AnalysisRequest, AnalysisResponse } from "./analysis.worker";
import { useProject } from "./store";

const HAS_WORKER = typeof Worker !== "undefined";

let sharedWorker: Worker | null = null;
function getWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL("./analysis.worker.ts", import.meta.url), {
      type: "module",
    });
  }
  return sharedWorker;
}

export function useAnalysis(): ProjectReport | null {
  const doc = useProject((s) => s.doc);
  const sim = useSettings((s) => s.settings.simulation);
  const options = useMemo<AnalyzeOptions>(
    () => ({
      maxMachinePeriodDeg: sim.max_machine_period_deg,
      transmissionAngleMinDeg: sim.transmission_angle_min_deg,
      pressureAngleWarnDeg: sim.pressure_angle_warn_deg,
      pressureAngleCriticalDeg: sim.pressure_angle_critical_deg,
      gravityMargin: sim.gravity_margin,
    }),
    [
      sim.max_machine_period_deg,
      sim.transmission_angle_min_deg,
      sim.pressure_angle_warn_deg,
      sim.pressure_angle_critical_deg,
      sim.gravity_margin,
    ],
  );

  // Fallback sincrono per Vitest / ambienti senza Web Worker.
  const syncReport = useMemo(
    () => (!HAS_WORKER && doc ? analyzeProject(doc, options) : null),
    [doc, options],
  );

  const [asyncReport, setAsyncReport] = useState<ProjectReport | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    if (!HAS_WORKER) return;
    if (!doc) {
      reqIdRef.current += 1;
      setAsyncReport(null);
      return;
    }
    const id = ++reqIdRef.current;
    const worker = getWorker();
    const onMessage = (ev: MessageEvent<AnalysisResponse>) => {
      if (ev.data.id === reqIdRef.current) setAsyncReport(ev.data.report);
    };
    worker.addEventListener("message", onMessage);
    const req: AnalysisRequest = { id, doc, options };
    worker.postMessage(req);
    return () => {
      worker.removeEventListener("message", onMessage);
    };
  }, [doc, options]);

  if (!doc) return null;
  return HAS_WORKER ? asyncReport : syncReport;
}

/** Diagnostica raggruppata per percorso esatto. */
export function issuesByPath(report: ProjectReport | null): Map<string, Diagnostic[]> {
  const map = new Map<string, Diagnostic[]>();
  for (const d of report?.issues ?? []) {
    const list = map.get(d.path);
    if (list) list.push(d);
    else map.set(d.path, [d]);
  }
  return map;
}
