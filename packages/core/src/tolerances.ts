/**
 * Tolleranza effettiva di un elemento (docs/schema_json.md §5, regola 8):
 * l'override con quel `target_id` (e, se indicato, quel `joint_type`) che fissa il
 * valore, altrimenti il valore globale.
 */
import type { Automa } from "@da/schema";

type ToleranceName = keyof Automa["tolerances"]["global"];
type JointType = Automa["tolerances"]["overrides"][number]["joint_type"];

export function effectiveTolerance(
  doc: Automa,
  targetId: string,
  name: ToleranceName,
  jointType?: JointType,
): number {
  for (const o of doc.tolerances.overrides) {
    if (o.target_id !== targetId) continue;
    if (jointType !== undefined && o.joint_type !== jointType) continue;
    const value = o[name];
    if (value !== undefined) return value;
  }
  return doc.tolerances.global[name];
}
