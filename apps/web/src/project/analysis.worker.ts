/**
 * Web Worker per il calcolo del report cinematico (`analyzeProject`) fuori dal thread UI
 * (docs/architecture.md §3, Milestone 3).
 *
 * `ProjectReport` usa solo tipi compatibili con Structured Clone (inclusi `Map`).
 */
import { type AnalyzeOptions, analyzeProject, type ProjectReport } from "@da/core";

export interface AnalysisRequest {
  id: number;
  doc: unknown;
  options: AnalyzeOptions;
}

export interface AnalysisResponse {
  id: number;
  report: ProjectReport;
}

/** Elabora una richiesta di analisi (esportata anche per i test unitari senza Worker). */
export function handleAnalysisRequest(req: AnalysisRequest): AnalysisResponse {
  return { id: req.id, report: analyzeProject(req.doc, req.options) };
}

const scope = globalThis as unknown as {
  onmessage: ((ev: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage?: (msg: AnalysisResponse) => void;
};

if (typeof scope.postMessage === "function" && typeof window === "undefined") {
  scope.onmessage = (ev: MessageEvent<AnalysisRequest>) => {
    scope.postMessage?.(handleAnalysisRequest(ev.data));
  };
}
