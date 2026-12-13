/** Marcatori della timeline e tracce dei moti, ricavati dal report del core. */
import {
  type Diagnostic,
  type MotionDerived,
  type MotionSeries,
  motionSeries,
  type ProjectReport,
  toNumber,
} from "@da/core";

export interface Marker {
  thetaDeg: number;
  severity: Diagnostic["severity"];
  code: string;
  message: string;
  path: string;
}

/**
 * Un marcatore per ogni problema con un θ. Il θ di un meccanismo è il primo nel giro
 * della sua manovella: si ripete a ogni giro dentro il periodo macchina.
 */
export function timelineMarkers(report: ProjectReport | null, periodDeg: number): Marker[] {
  const data = report?.data;
  const graph = report?.graph;
  const markers: Marker[] = [];
  for (const d of report?.issues ?? []) {
    if (d.theta_deg === undefined) continue;
    const push = (thetaDeg: number) =>
      markers.push({
        thetaDeg,
        severity: d.severity,
        code: d.code,
        message: d.message,
        path: d.path,
      });
    const index = /^mechanisms\[(\d+)\]/.exec(d.path)?.[1];
    const m = index === undefined ? undefined : data?.mechanisms[Number(index)];
    const shaftNode = m ? graph?.shafts.get(m.shaft_id) : undefined;
    const ratio = shaftNode?.mode === "continuous" ? shaftNode.ratio : undefined;
    if (!ratio) {
      // Un solo θ (moti, trasmissioni): vale anche alla fine esatta del periodo.
      push(Math.min(d.theta_deg, periodDeg));
      continue;
    }
    // θ nel primo giro della manovella, ripetuto: la fine del periodo coincide con 0°.
    const every = 360 / Math.abs(toNumber(ratio));
    for (let t = d.theta_deg; t < periodDeg - 1e-9; t += every) push(t);
  }
  return markers;
}

export interface MotionTrack {
  id: string;
  kind: string;
  derived: MotionDerived | null;
  series: MotionSeries | null;
}

export function motionTracks(report: ProjectReport | null): MotionTrack[] {
  const data = report?.data;
  const graph = report?.graph;
  if (!data || !graph) return [];
  return data.motions.map((mo, i) => {
    const derived = report.derived?.motions[i] ?? null;
    return {
      id: mo.id,
      kind: mo.kind,
      derived,
      series: derived?.status === "ok" ? motionSeries(data, graph, mo) : null,
    };
  });
}

/** Estremi dei valori scalari di una serie (voluto e ottenuto insieme). */
export function seriesRange(series: MotionSeries): [number, number] | null {
  const values = [...series.obtained, ...series.desired].filter(
    (v): v is number => typeof v === "number",
  );
  if (!values.length) return null;
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-9) {
    lo -= 1;
    hi += 1;
  }
  return [lo, hi];
}
