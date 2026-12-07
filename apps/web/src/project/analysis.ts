/** Report del core sul documento aperto, ricalcolato a ogni modifica. */
import { analyzeProject, type Diagnostic, type ProjectReport } from "@da/core";
import { useMemo } from "react";
import { useSettings } from "../settings/store";
import { useProject } from "./store";

export function useAnalysis(): ProjectReport | null {
  const doc = useProject((s) => s.doc);
  const sim = useSettings((s) => s.settings.simulation);
  return useMemo(
    () =>
      doc
        ? analyzeProject(doc, {
            maxMachinePeriodDeg: sim.max_machine_period_deg,
            transmissionAngleMinDeg: sim.transmission_angle_min_deg,
            pressureAngleWarnDeg: sim.pressure_angle_warn_deg,
            pressureAngleCriticalDeg: sim.pressure_angle_critical_deg,
            gravityMargin: sim.gravity_margin,
          })
        : null,
    [
      doc,
      sim.max_machine_period_deg,
      sim.transmission_angle_min_deg,
      sim.pressure_angle_warn_deg,
      sim.pressure_angle_critical_deg,
      sim.gravity_margin,
    ],
  );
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
