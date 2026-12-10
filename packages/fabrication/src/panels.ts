/**
 * Generatore dei pannelli 2D del supporto (`mount.panels`: denti a incastro e fori
 * `exit_ports` con `mode: "boolean_subtract"`) — docs/spec.md §3.6, M5.
 */
import { effectiveTolerance } from "@da/core";
import { circleContour2D, orientContour2D, rectContour2D, stableParamsHash } from "./fasteners";
import type { Automa, FabricationPartIR, V2 } from "./types";

interface FaceSpec {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  /** Normale uscente della faccia del supporto. */
  readonly normalAxis: 0 | 1 | 2;
  readonly normalSign: -1 | 1;
  /** Coordinate (x, y, z) del centro della faccia nello spazio mondo. */
  readonly centerWorld: readonly [number, number, number];
  /** Assi 3D corrispondenti a `(u_panel, v_panel)` del pannello 2D. */
  readonly uAxis: 0 | 1 | 2;
  readonly vAxis: 0 | 1 | 2;
  /** Se i bordi hanno denti maschio (`tabs`) o femmina (`slots`). */
  readonly tabbedEdges: readonly [boolean, boolean, boolean, boolean];
}

/**
 * Costruisce un bordo rettilineo con denti a incastro (finger joints) da `p0` a `p1`,
 * sporgenti lungo la normale esterna `outNormal` se `tabs = true`, rientranti di `thickness`
 * se `tabs = false`, con gioco `clearance`.
 */
function fingerEdgePoints(
  p0: V2,
  p1: V2,
  outNormal: V2,
  thickness: number,
  fingerWidth: number,
  clearance: number,
  tabs: boolean,
): V2[] {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const len = Math.hypot(dx, dy);
  if (len < fingerWidth * 3 || thickness <= 0) return [p0];
  const tx = dx / len;
  const ty = dy / len;
  // Numero dispari di segmenti così i due angoli restano pieni e simmetrici
  let count = Math.max(3, Math.floor(len / fingerWidth));
  if (count % 2 === 0) count -= 1;
  const segLen = len / count;
  const halfClear = Math.min(clearance / 2, segLen * 0.2);
  const pts: V2[] = [p0];

  for (let i = 1; i < count; i += 2) {
    const s0 = i * segLen + (tabs ? halfClear : -halfClear);
    const s1 = (i + 1) * segLen - (tabs ? halfClear : -halfClear);
    const depth = tabs ? thickness : -thickness;
    const at = (s: number, d: number): V2 => [
      p0[0] + tx * s + outNormal[0] * d,
      p0[1] + ty * s + outNormal[1] * d,
    ];
    pts.push(at(s0, 0), at(s0, depth), at(s1, depth), at(s1, 0));
  }
  return pts;
}

function buildPanelOuter(
  w: number,
  h: number,
  thickness: number,
  fingerWidth: number,
  clearance: number,
  tabbed: readonly [boolean, boolean, boolean, boolean],
): V2[] {
  const hw = w / 2;
  const hh = h / 2;
  const corners: readonly V2[] = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];
  const normals: readonly V2[] = [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ];
  const pts: V2[] = [];
  for (let e = 0; e < 4; e++) {
    const a = corners[e] as V2;
    const b = corners[(e + 1) % 4] as V2;
    const n = normals[e] as V2;
    pts.push(...fingerEdgePoints(a, b, n, thickness, fingerWidth, clearance, tabbed[e] ?? false));
  }
  return orientContour2D(pts, true);
}

/**
 * Genera i 6 pannelli 2D del supporto (`bottom`, `top`, `left`, `right`, `front`, `back`)
 * quando `mount.panels` è definito, completi di fori `exit_ports` con `mode: "boolean_subtract"`.
 */
export function buildMountPanelsIR(doc: Automa): FabricationPartIR[] {
  const panels = doc.mount.panels;
  if (!panels) return [];

  const [sx, sy, sz] = doc.mount.size;
  const clearance = effectiveTolerance(doc, "mount", "panel_slot_clearance");
  const t = panels.thickness;
  const fw = panels.finger_width;
  const zMin = doc.mount.kind === "pedestal" ? 0 : -sz / 2;
  const zMid = zMin + sz / 2;
  const yMin = doc.mount.kind === "pedestal" ? -sy / 2 : 0;
  const yMid = yMin + sy / 2;

  const faces: FaceSpec[] = [
    {
      id: "panel_bottom",
      label: "Pannello base",
      width: sx - 2 * t,
      height: sy - 2 * t,
      normalAxis: 2,
      normalSign: -1,
      centerWorld: [0, yMid, zMin],
      uAxis: 0,
      vAxis: 1,
      tabbedEdges: [true, true, true, true],
    },
    {
      id: "panel_top",
      label: "Pannello superiore",
      width: sx - 2 * t,
      height: sy - 2 * t,
      normalAxis: 2,
      normalSign: 1,
      centerWorld: [0, yMid, zMin + sz],
      uAxis: 0,
      vAxis: 1,
      tabbedEdges: [true, true, true, true],
    },
    {
      id: "panel_front",
      label: "Pannello anteriore",
      width: sx,
      height: sz,
      normalAxis: 1,
      normalSign: -1,
      centerWorld: [0, yMin, zMid],
      uAxis: 0,
      vAxis: 2,
      tabbedEdges: [false, true, false, true],
    },
    {
      id: "panel_back",
      label: "Pannello posteriore",
      width: sx,
      height: sz,
      normalAxis: 1,
      normalSign: 1,
      centerWorld: [0, yMin + sy, zMid],
      uAxis: 0,
      vAxis: 2,
      tabbedEdges: [false, true, false, true],
    },
    {
      id: "panel_left",
      label: "Pannello sinistro",
      width: sy - 2 * t,
      height: sz,
      normalAxis: 0,
      normalSign: -1,
      centerWorld: [-sx / 2, yMid, zMid],
      uAxis: 1,
      vAxis: 2,
      tabbedEdges: [false, false, false, false],
    },
    {
      id: "panel_right",
      label: "Pannello destro",
      width: sy - 2 * t,
      height: sz,
      normalAxis: 0,
      normalSign: 1,
      centerWorld: [sx / 2, yMid, zMid],
      uAxis: 1,
      vAxis: 2,
      tabbedEdges: [false, false, false, false],
    },
  ];

  return faces.map((face) => {
    const outer = buildPanelOuter(face.width, face.height, t, fw, clearance, face.tabbedEdges);
    const holes: V2[][] = [];

    for (const ep of doc.mount.exit_ports) {
      if (ep.mode !== "boolean_subtract") continue;
      const dist = Math.abs(ep.position[face.normalAxis] - face.centerWorld[face.normalAxis]);
      const reach = ep.shape === "cylinder" ? ep.length / 2 : Math.max(...ep.size) / 2;
      if (dist > reach + t + 1) continue;

      const u = ep.position[face.uAxis] - face.centerWorld[face.uAxis];
      const v = ep.position[face.vAxis] - face.centerWorld[face.vAxis];
      // Verifica che il foro cada dentro il pannello
      if (Math.abs(u) > face.width / 2 || Math.abs(v) > face.height / 2) continue;

      if (ep.shape === "cylinder") {
        holes.push(circleContour2D(ep.radius, 36, [u, v], false));
      } else {
        const wu = ep.size[face.uAxis];
        const hv = ep.size[face.vAxis];
        holes.push(rectContour2D(wu, hv, [u, v], false));
      }
    }

    return {
      id: face.id,
      label: face.label,
      category: "panel",
      process: "laser_panels",
      exports: ["svg", "dxf", "stl"],
      params_hash: stableParamsHash({ face, t, fw, clearance, holesCount: holes.length }),
      thickness_mm: t,
      outer,
      holes,
      operations: [{ kind: "extrude", depth_mm: t }],
    };
  });
}
