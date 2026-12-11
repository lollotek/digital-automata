/**
 * Generatore dei pannelli 2D a incastro del supporto (`mount.panels`) e delle dime di
 * foratura 2D (`templates`), con proiezione esatta degli `exit_ports` secondo `axis`
 * (docs/spec.md §3.6, M5).
 */
import {
  add,
  dot,
  effectiveTolerance,
  mechanismPlane,
  orthonormalBasisFromW,
  scale,
  sub,
  unit,
  type V3,
} from "@da/core";
import { circleContour2D, orientContour2D, stableParamsHash } from "./fasteners";
import type { Automa, FabricationPartIR, V2 } from "./types";

/** Parete radiale della boccola stampata attorno al foro di scorrimento (mm). */
export const BUSHING_WALL_MM = 2.0;
/** Sporgenza radiale e spessore della flangia di battuta della boccola (mm). */
export const BUSHING_FLANGE_WIDTH_MM = 1.5;
export const BUSHING_FLANGE_HEIGHT_MM = 1.5;

/** Quote di una boccola di scorrimento e del foro che la accoglie nella parete del supporto. */
export interface BushingSpec {
  /** Raggio del foro di scorrimento: albero + `running_clearance_radial` dell'albero. */
  readonly boreRadius: number;
  /** Raggio esterno del manicotto inserito nella parete. */
  readonly outerRadius: number;
  readonly flangeRadius: number;
  readonly flangeHeight: number;
  /** Lunghezza del manicotto oltre la flangia: pari allo spessore della parete. */
  readonly sleeveLength: number;
  /** Lunghezza totale della boccola (flangia + manicotto). */
  readonly totalLength: number;
  /** Raggio del foro in parete / dima: manicotto + `press_fit_radial` del supporto. */
  readonly panelHoleRadius: number;
}

/**
 * Unica fonte delle quote delle boccole (M7): la usano sia le parti `bushing` dell'IR
 * sia le dime di foratura, così il foro in parete accoglie sempre il manicotto con
 * l'interferenza `press_fit_radial` del supporto (`target_id: "mount"`).
 */
export function bushingSpec(doc: Automa, shaft: Automa["shafts"][number]): BushingSpec {
  const runClear = effectiveTolerance(doc, shaft.id, "running_clearance_radial", "running_fit");
  const pressFit = effectiveTolerance(doc, "mount", "press_fit_radial", "press_fit");
  const boreRadius = Math.max(0.5, shaft.diameter / 2 + runClear);
  const outerRadius = boreRadius + BUSHING_WALL_MM;
  const sleeveLength = Math.max(3.0, doc.mount.panels?.thickness ?? 5.0);
  return {
    boreRadius,
    outerRadius,
    flangeRadius: outerRadius + BUSHING_FLANGE_WIDTH_MM,
    flangeHeight: BUSHING_FLANGE_HEIGHT_MM,
    sleeveLength,
    totalLength: sleeveLength + BUSHING_FLANGE_HEIGHT_MM,
    panelHoleRadius: Math.max(boreRadius + 0.5, outerRadius + pressFit),
  };
}

export type EdgeJointKind = "male" | "female";

export interface FaceSpec {
  readonly id: string;
  readonly label: string;
  /** Dimensioni nominali esterne del pannello (coincidono esattamente con `mount.size`). */
  readonly width: number;
  readonly height: number;
  /** Normale uscente unitaria della faccia nello spazio mondo. */
  readonly normalWorld: V3;
  /** Versori locali `u`, `v` del pannello nello spazio mondo. */
  readonly uWorld: V3;
  readonly vWorld: V3;
  /** Coordinate del centro della faccia nello spazio mondo. */
  readonly centerWorld: V3;
  /**
   * Tipo di incastro sui 4 lati in ordine `[bottom (-v), right (+u), top (+v), left (-u)]`.
   * - `female`: angoli e tratti pari sul bordo esterno (`0`), cave rientrate di `t` sui tratti dispari.
   * - `male`: angoli e tratti pari rientrati di `t` (`-t`), denti sporgenti fino al bordo esterno (`0`) sui tratti dispari.
   */
  readonly edges: readonly [EdgeJointKind, EdgeJointKind, EdgeJointKind, EdgeJointKind];
}

/**
 * Calcola numero dispari di segmenti (`>= 3`) e passo identico per entrambi i pannelli
 * che condividono uno spigolo di lunghezza nominale `nominalLen` (tratto interno `L - 2t`).
 */
export function fingerJointLayout(
  nominalLen: number,
  thickness: number,
  fingerWidth: number,
): { innerLen: number; count: number; segLen: number } {
  const innerLen = Math.max(0, nominalLen - 2 * thickness);
  if (innerLen < fingerWidth * 2 || thickness <= 0) {
    return { innerLen, count: 1, segLen: innerLen };
  }
  let count = Math.max(3, Math.floor(innerLen / fingerWidth));
  if (count % 2 === 0) count -= 1;
  return { innerLen, count, segLen: innerLen / count };
}

/**
 * Genera i vertici lungo un lato rettilineo da `p0` a `p1` (lunghezza nominale `L`),
 * con normale esterna `outNormal`:
 * - `d = 0` = bordo esterno nominale della scatola;
 * - `d = -thickness` = rientranza interna.
 * In questo modo la scatola assemblata ha ingombro esterno ESATTAMENTE `sx × sy × sz`,
 * e due lati accoppiati (`male` vs `female`) hanno stesso numero di denti, stesso passo
 * e profili complementari.
 */
function buildJointEdge(
  p0: V2,
  p1: V2,
  outNormal: V2,
  thickness: number,
  fingerWidth: number,
  clearance: number,
  kind: EdgeJointKind,
): V2[] {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const len = Math.hypot(dx, dy);
  const tx = dx / len;
  const ty = dy / len;
  const at = (s: number, d: number): V2 => [
    p0[0] + tx * s + outNormal[0] * d,
    p0[1] + ty * s + outNormal[1] * d,
  ];

  const { count, segLen } = fingerJointLayout(len, thickness, fingerWidth);
  if (count < 3) return [];

  const baseD = edgeBaseOffset(kind, thickness);
  const featD = kind === "female" ? -thickness : 0;
  const halfClear = Math.min(Math.max(0, clearance) / 2, segLen * 0.2);
  const pts: V2[] = [];

  for (let i = 1; i < count; i += 2) {
    // `male`: dente leggermente stretto di `clearance/2` per fianco; `female`: cava leggermente larga
    const s0 = thickness + i * segLen + (kind === "male" ? halfClear : -halfClear);
    const s1 = thickness + (i + 1) * segLen - (kind === "male" ? halfClear : -halfClear);
    pts.push(at(s0, baseD), at(s0, featD), at(s1, featD), at(s1, baseD));
  }
  return pts;
}

/** Scostamento della linea di base di un lato rispetto al bordo nominale (`0` o `-t`). */
function edgeBaseOffset(kind: EdgeJointKind, thickness: number): number {
  return kind === "female" ? 0 : -thickness;
}

function buildPanelOuter(
  w: number,
  h: number,
  thickness: number,
  fingerWidth: number,
  clearance: number,
  edges: readonly [EdgeJointKind, EdgeJointKind, EdgeJointKind, EdgeJointKind],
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
    const kind = edges[e] as EdgeJointKind;
    // Angolo = intersezione delle linee di base del lato precedente e di questo: un lato
    // `male` rientra di `t`, quindi l'angolo resta al pannello che lo possiede (`female`)
    // senza cunei diagonali né sovrapposizioni con i pannelli adiacenti.
    const prev = (e + 3) % 4;
    const nPrev = normals[prev] as V2;
    const dPrev = edgeBaseOffset(edges[prev] as EdgeJointKind, thickness);
    const dCur = edgeBaseOffset(kind, thickness);
    pts.push([a[0] + nPrev[0] * dPrev + n[0] * dCur, a[1] + nPrev[1] * dPrev + n[1] * dCur]);
    pts.push(...buildJointEdge(a, b, n, thickness, fingerWidth, clearance, kind));
  }
  return orientContour2D(pts, true);
}

/** Invilluppo convesso 2D (Andrew's monotone chain) per proiettare box orientate sul pannello. */
function convexHull2D(points: readonly V2[]): V2[] {
  if (points.length <= 3) return [...points];
  const sorted = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross2 = (o: V2, a: V2, b: V2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: V2[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross2(lower[lower.length - 2] as V2, lower[lower.length - 1] as V2, p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: V2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i] as V2;
    while (
      upper.length >= 2 &&
      cross2(upper[upper.length - 2] as V2, upper[upper.length - 1] as V2, p) <= 0
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Proietta un `exit_port` (`cylinder` o `box` orientato secondo `ep.axis`) sul piano
 * della faccia `face`, restituendo il foro 2D (CW) oppure `null` se il corridoio non attraversa la faccia.
 */
function projectExitPortOnFace(
  ep: Automa["mount"]["exit_ports"][number],
  face: FaceSpec,
  panelThickness: number,
): V2[] | null {
  const wPort = unit(ep.axis);
  if (!wPort) return null;
  const basis = orthonormalBasisFromW(wPort);
  const relCenter = sub(ep.position, face.centerWorld);
  const distToPlane = dot(relCenter, face.normalWorld);

  if (ep.shape === "cylinder") {
    const cosTheta = dot(wPort, face.normalWorld);
    if (Math.abs(cosTheta) < 0.08) return null; // Cilindro parallelo al pannello
    const reach =
      (ep.length / 2) * Math.abs(cosTheta) +
      ep.radius * Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
    if (Math.abs(distToPlane) > reach + panelThickness) return null;

    // Intersezione esatta della superficie cilindrica con il piano del pannello (cerchio o ellisse)
    const segs = 40;
    const pts: V2[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (2 * Math.PI * i) / segs;
      const radial = add(
        scale(basis.u, ep.radius * Math.cos(a)),
        scale(basis.v, ep.radius * Math.sin(a)),
      );
      const p0 = add(ep.position, radial);
      const tHit = -dot(sub(p0, face.centerWorld), face.normalWorld) / cosTheta;
      const hit = add(p0, scale(wPort, tHit));
      const d = sub(hit, face.centerWorld);
      pts.push([dot(d, face.uWorld), dot(d, face.vWorld)]);
    }
    // Verifica che il centro dell'impronta cada dentro il pannello
    const uAvg = pts.reduce((acc, p) => acc + p[0], 0) / pts.length;
    const vAvg = pts.reduce((acc, p) => acc + p[1], 0) / pts.length;
    if (Math.abs(uAvg) > face.width / 2 || Math.abs(vAvg) > face.height / 2) return null;
    return orientContour2D(pts, false);
  }

  // `shape === "box"`: `ep.size` è nella terna locale `(u, v, w)` del port (schema_json.md §3.3 / scene3d.ts)
  const [bx, by, bz] = ep.size;
  const hx = bx / 2;
  const hy = by / 2;
  const hz = bz / 2;
  const extentAlongNormal =
    Math.abs(dot(basis.u, face.normalWorld)) * hx +
    Math.abs(dot(basis.v, face.normalWorld)) * hy +
    Math.abs(dot(basis.w, face.normalWorld)) * hz;
  if (Math.abs(distToPlane) > extentAlongNormal + panelThickness) return null;

  const projected: V2[] = [];
  for (const sx of [-hx, hx]) {
    for (const sy of [-hy, hy]) {
      for (const sz of [-hz, hz]) {
        const corner = add(
          ep.position,
          add(scale(basis.u, sx), add(scale(basis.v, sy), scale(basis.w, sz))),
        );
        const d = sub(corner, face.centerWorld);
        projected.push([dot(d, face.uWorld), dot(d, face.vWorld)]);
      }
    }
  }
  const hull = convexHull2D(projected);
  if (hull.length < 3) return null;
  const uAvg = hull.reduce((acc, p) => acc + p[0], 0) / hull.length;
  const vAvg = hull.reduce((acc, p) => acc + p[1], 0) / hull.length;
  if (Math.abs(uAvg) > face.width / 2 || Math.abs(vAvg) > face.height / 2) return null;
  return orientContour2D(hull, false);
}

/** Terne e tipi di incastro delle 6 facce del supporto (anche per i test di assemblaggio). */
export function mountFaceSpecs(doc: Automa): FaceSpec[] {
  const [sx, sy, sz] = doc.mount.size;
  const zMin = doc.mount.kind === "pedestal" ? 0 : -sz / 2;
  const zMid = zMin + sz / 2;
  const yMin = doc.mount.kind === "pedestal" ? -sy / 2 : 0;
  const yMid = yMin + sy / 2;

  return [
    {
      id: "panel_bottom",
      label: "Pannello base",
      width: sx,
      height: sy,
      normalWorld: [0, 0, -1],
      uWorld: [1, 0, 0],
      vWorld: [0, 1, 0],
      centerWorld: [0, yMid, zMin],
      // front/back = male (entrano in front/back), left/right = female (ricevono left/right)
      edges: ["male", "female", "male", "female"],
    },
    {
      id: "panel_top",
      label: "Pannello superiore",
      width: sx,
      height: sy,
      normalWorld: [0, 0, 1],
      uWorld: [1, 0, 0],
      vWorld: [0, 1, 0],
      centerWorld: [0, yMid, zMin + sz],
      edges: ["male", "female", "male", "female"],
    },
    {
      id: "panel_front",
      label: "Pannello anteriore",
      width: sx,
      height: sz,
      normalWorld: [0, -1, 0],
      uWorld: [1, 0, 0],
      vWorld: [0, 0, 1],
      centerWorld: [0, yMin, zMid],
      // Possiede gli 8 angoli: tutte e 4 le pareti adiacenti si innestano nelle sue cave
      edges: ["female", "female", "female", "female"],
    },
    {
      id: "panel_back",
      label: "Pannello posteriore",
      width: sx,
      height: sz,
      normalWorld: [0, 1, 0],
      uWorld: [1, 0, 0],
      vWorld: [0, 0, 1],
      centerWorld: [0, yMin + sy, zMid],
      edges: ["female", "female", "female", "female"],
    },
    {
      id: "panel_left",
      label: "Pannello sinistro",
      width: sy,
      height: sz,
      normalWorld: [-1, 0, 0],
      uWorld: [0, 1, 0],
      vWorld: [0, 0, 1],
      centerWorld: [-sx / 2, yMid, zMid],
      // Tutti e 4 i lati sono male: denti complementari a bottom, top, front, back
      edges: ["male", "male", "male", "male"],
    },
    {
      id: "panel_right",
      label: "Pannello destro",
      width: sy,
      height: sz,
      normalWorld: [1, 0, 0],
      uWorld: [0, 1, 0],
      vWorld: [0, 0, 1],
      centerWorld: [sx / 2, yMid, zMid],
      edges: ["male", "male", "male", "male"],
    },
  ];
}

/**
 * Genera i 6 pannelli 2D a incastro del supporto (`mount.panels`) con denti/cave
 * complementari su tutti e 12 gli spigoli e fori `exit_ports` proiettati secondo `axis`.
 */
export function buildMountPanelsIR(doc: Automa): FabricationPartIR[] {
  const panels = doc.mount.panels;
  if (!panels) return [];

  const clearance = effectiveTolerance(doc, "mount", "panel_slot_clearance");
  const t = panels.thickness;
  const fw = panels.finger_width;

  return mountFaceSpecs(doc).map((face) => {
    const outer = buildPanelOuter(face.width, face.height, t, fw, clearance, face.edges);
    const holes: V2[][] = [];

    for (const ep of doc.mount.exit_ports) {
      if (ep.mode !== "boolean_subtract") continue;
      const hole = projectExitPortOnFace(ep, face, t);
      if (hole) holes.push(hole);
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

/**
 * Genera dime di foratura 2D (`templates`) per le pareti del supporto attraversate da
 * alberi o usate come riferimento per i perni fissi dei meccanismi (`ground_pivot`, `pivot`),
 * esportabili in SVG/DXF 1:1 (docs/roadmap.md M5).
 */
export function buildDrillingTemplatesIR(doc: Automa): FabricationPartIR[] {
  const faces = mountFaceSpecs(doc);
  const out: FabricationPartIR[] = [];

  for (const face of faces) {
    const holes: V2[][] = [];
    const labels: { label: string; pos: V2 }[] = [];

    // 1. Intersezione degli alberi con il piano della faccia (se perpendicolari o quasi)
    for (const shaft of doc.shafts) {
      const ax = unit(shaft.axis);
      if (!ax) continue;
      const cosTheta = dot(ax, face.normalWorld);
      if (Math.abs(cosTheta) < 0.7) continue;
      const tHit = -dot(sub(shaft.position, face.centerWorld), face.normalWorld) / cosTheta;
      // Verifica che l'albero arrivi almeno in prossimità della parete (entro 15 mm)
      if (tHit < shaft.span[0] - 15 || tHit > shaft.span[1] + 15) continue;
      const hit = add(shaft.position, scale(ax, tHit));
      const d = sub(hit, face.centerWorld);
      const u = dot(d, face.uWorld);
      const v = dot(d, face.vWorld);
      if (Math.abs(u) > face.width / 2 - 2 || Math.abs(v) > face.height / 2 - 2) continue;
      // Foro per la boccola stampata (M7), non per l'albero nudo: stesse quote della parte `bushing`
      const holeR = bushingSpec(doc, shaft).panelHoleRadius;
      holes.push(circleContour2D(holeR, 48, [u, v], false));
      labels.push({ label: shaft.id, pos: [u, v + holeR + 3] });
    }

    // 2. Perni fissi a telaio dei meccanismi il cui asse è parallelo alla normale della faccia
    for (const m of doc.mechanisms) {
      if (!m.enabled) continue;
      const plane = mechanismPlane(doc, m);
      if (!plane) continue;
      if (Math.abs(dot(plane.axis, face.normalWorld)) < 0.9) continue;
      const pivot2D: V2 | null =
        m.kind === "four_bar"
          ? m.ground_pivot
          : m.kind === "slotted_lever"
            ? m.lever_pivot
            : m.kind === "radial_cam" && m.follower.motion === "oscillating"
              ? m.follower.pivot
              : null;
      if (!pivot2D) continue;
      const pWorld = add(plane.origin, add(scale(plane.u, pivot2D[0]), scale(plane.v, pivot2D[1])));
      const d = sub(pWorld, face.centerWorld);
      const u = dot(d, face.uWorld);
      const v = dot(d, face.vWorld);
      if (Math.abs(u) > face.width / 2 - 2 || Math.abs(v) > face.height / 2 - 2) continue;
      holes.push(circleContour2D(1.5, 24, [u, v], false));
      labels.push({ label: `${m.id}_pivot`, pos: [u, v + 3.5] });
    }

    if (holes.length === 0) continue;

    const hw = face.width / 2;
    const hh = face.height / 2;
    const outer = orientContour2D(
      [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ],
      true,
    );

    out.push({
      id: `dima_${face.id.replace("panel_", "")}`,
      label: `Dima foratura ${face.label.replace("Pannello ", "")}`,
      category: "template",
      process: "laser_panels",
      exports: ["svg", "dxf"],
      params_hash: stableParamsHash({ faceId: face.id, holesCount: holes.length, labels }),
      thickness_mm: 1.0,
      outer,
      holes,
      operations: [
        { kind: "extrude", depth_mm: 1.0 },
        ...labels.map((l) => ({
          kind: "marker_emboss" as const,
          label: l.label,
          position: l.pos,
          size_mm: 2.5,
          depth_mm: 0.4,
        })),
      ],
    });
  }

  return out;
}
