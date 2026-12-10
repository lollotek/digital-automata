/**
 * Generatore di provini fisici di calibrazione (`calibration_tests`) con marcatori
 * in rilievo (`embossed`) o tacche (`notches`) e mappatura sulle tolleranze globali
 * (docs/spec.md §3.6, docs/roadmap.md M5).
 */
import { circleContour2D, orientContour2D, rectContour2D, stableParamsHash } from "./fasteners";
import type { Automa, FabricationPartIR, OperationIR, V2 } from "./types";

type CalibrationTestDoc = Automa["calibration_tests"][number];
type JointType = Automa["tolerances"]["overrides"][number]["joint_type"];

export interface CalibrationOverrideTarget {
  readonly target_id: string;
  readonly joint_type: JointType;
}

/**
 * Tipo di giunto a cui si riferisce ciascuna tolleranza: un override per `(target_id,
 * joint_type)` riceve solo i parametri del provino coerenti con quel giunto.
 * `panel_slot_clearance` riguarda incastri fissi (`fixed`).
 */
export const TOLERANCE_JOINT_TYPE: Readonly<Record<string, JointType>> = {
  running_clearance_radial: "running_fit",
  running_clearance_axial: "running_fit",
  sliding_clearance_radial: "sliding_fit",
  press_fit_radial: "press_fit",
  gear_backlash_circular: "gear_mesh",
  panel_slot_clearance: "fixed",
};

const BASE_PIN_DIAMETER_MM = 6.0;
/** Altezza delle cifre in rilievo: con tratto ≥ 0,8 mm restano leggibili con ugello da 0,4 mm. */
const EMBOSS_TEXT_HEIGHT_MM = 4.0;
const BASE_SLOT_WIDTH_MM = 5.0;
const COUPON_THICKNESS_MM = 4.0;
const CELL_PITCH_MM = 16.0;
const ROW_HEIGHT_MM = 18.0;
const MARGIN_MM = 6.0;

/**
 * Genera la geometria 2D/3D (IR) di un provino di calibrazione.
 * Ogni parametro occupa una riga con un foro o asola calibrata per ciascun valore della `series`,
 * più marcatori `embossed` (valore numerico in rilievo) o `notches` (tacche progressive sul bordo).
 */
export function buildCalibrationTestIR(test: CalibrationTestDoc): FabricationPartIR {
  const maxSeries = Math.max(2, ...test.parameters.map((p) => p.series.length));
  const width = MARGIN_MM * 2 + maxSeries * CELL_PITCH_MM;
  const height = MARGIN_MM * 2 + test.parameters.length * ROW_HEIGHT_MM;

  // Contorno esterno rettangolare con smusso di riferimento in basso a sinistra
  const hw = width / 2;
  const hh = height / 2;
  const chamfer = 3.0;
  const outer: V2[] = orientContour2D(
    [
      [-hw + chamfer, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
      [-hw, -hh + chamfer],
    ],
    true,
  );

  const holes: V2[][] = [];
  const operations: OperationIR[] = [{ kind: "extrude", depth_mm: COUPON_THICKNESS_MM }];

  test.parameters.forEach((param, rowIdx) => {
    const cy = hh - MARGIN_MM - (rowIdx + 0.5) * ROW_HEIGHT_MM;
    param.series.forEach((val, colIdx) => {
      const cx = -hw + MARGIN_MM + (colIdx + 0.5) * CELL_PITCH_MM;
      if (param.name === "panel_slot_clearance" || param.name === "running_clearance_axial") {
        // Asola rettangolare calibrata
        const slotW = Math.max(1.0, BASE_SLOT_WIDTH_MM + val);
        const slotH = 8.0;
        holes.push(rectContour2D(slotW, slotH, [cx, cy - 1.5], false));
      } else {
        // Foro circolare calibrato (diametro nominale + 2 × gioco radiale / backlash)
        const diam = Math.max(1.5, BASE_PIN_DIAMETER_MM + 2 * val);
        holes.push(circleContour2D(diam / 2, 36, [cx, cy - 1.5], false));
      }

      if (test.marker_style === "embossed") {
        operations.push({
          kind: "marker_emboss",
          label: val.toFixed(2),
          position: [cx, cy + 5.4],
          size_mm: EMBOSS_TEXT_HEIGHT_MM,
          depth_mm: 0.8,
        });
      } else {
        // `notches`: tacche progressive `colIdx + 1` per identificare il passo anche su scale ridotte
        const notchCount = colIdx + 1;
        const step = 1.6;
        const x0 = cx - ((notchCount - 1) * step) / 2;
        for (let k = 0; k < notchCount; k++) {
          operations.push({
            kind: "marker_notch",
            label: `${colIdx + 1}`,
            position: [x0 + k * step, cy + 5.6],
            size_mm: 0.9,
            depth_mm: 1.0,
          });
        }
      }
    });
  });

  const process = test.process === "laser" ? "laser_panels" : test.process;
  return {
    id: `calibration_${test.id}`,
    label: `Provino ${test.id}`,
    category: "calibration_test",
    process,
    exports: test.process === "laser" ? ["svg", "dxf", "stl"] : ["stl", "svg"],
    params_hash: stableParamsHash(test),
    thickness_mm: COUPON_THICKNESS_MM,
    outer,
    holes,
    operations,
  };
}

/**
 * Applica i valori `selected` (non null) di un provino di calibrazione:
 * - se `overrideTarget` è omesso, aggiorna `tolerances.global` preservando gli `overrides`
 *   e imposta `applied_to_global = true`;
 * - se `overrideTarget` è specificato, crea o aggiorna l'override corrispondente in
 *   `tolerances.overrides` per `(target_id, joint_type)` lasciando intatto `tolerances.global`;
 *   vi scrive solo i parametri coerenti con `joint_type` (`TOLERANCE_JOINT_TYPE`), gli altri
 *   finiscono in `skipped`.
 */
export function applyCalibrationToTolerances(
  doc: Automa,
  testId: string,
  overrideTarget?: CalibrationOverrideTarget,
): {
  doc: Automa;
  updated: readonly { name: string; value: number }[];
  skipped: readonly string[];
} {
  const next = structuredClone(doc);
  const test = next.calibration_tests.find((t) => t.id === testId);
  if (!test) return { doc: next, updated: [], skipped: [] };

  const updated: { name: string; value: number }[] = [];
  const skipped: string[] = [];
  if (overrideTarget) {
    const relevant = test.parameters.filter(
      (p) => p.selected !== null && TOLERANCE_JOINT_TYPE[p.name] === overrideTarget.joint_type,
    );
    for (const p of test.parameters) {
      if (p.selected !== null && !relevant.includes(p)) skipped.push(p.name);
    }
    if (relevant.length === 0) return { doc: next, updated, skipped };
    let ov = next.tolerances.overrides.find(
      (o) => o.target_id === overrideTarget.target_id && o.joint_type === overrideTarget.joint_type,
    );
    if (!ov) {
      ov = { target_id: overrideTarget.target_id, joint_type: overrideTarget.joint_type };
      next.tolerances.overrides.push(ov);
    }
    for (const param of relevant) {
      if (param.selected === null) continue;
      ov[param.name] = param.selected;
      updated.push({ name: param.name, value: param.selected });
    }
    return { doc: next, updated, skipped };
  }

  for (const param of test.parameters) {
    if (param.selected === null) continue;
    next.tolerances.global[param.name] = param.selected;
    updated.push({ name: param.name, value: param.selected });
  }
  if (updated.length > 0) {
    test.applied_to_global = true;
  }
  return { doc: next, updated, skipped };
}
