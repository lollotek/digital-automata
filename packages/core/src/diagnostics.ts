/** Diagnostica del core: problemi con gravità e, se dipendono dal ciclo, angolo θ. */

export type Severity = "error" | "warning";

export interface Diagnostic {
  /** Codice stabile, es. `transmission_cycle` (docs/schema_json.md §5). */
  code: string;
  severity: Severity;
  /** Percorso JSON del campo coinvolto, es. `transmissions[0]`. */
  path: string;
  message: string;
  /** Angolo θ dell'albero principale (gradi) in cui il problema si presenta. */
  theta_deg?: number;
}

export const hasErrors = (items: readonly Diagnostic[]): boolean =>
  items.some((d) => d.severity === "error");
