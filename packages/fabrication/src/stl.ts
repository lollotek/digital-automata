/**
 * Export STL binario watertight tramite `manifold-3d` (WASM, docs/architecture.md §2.1, M5).
 * Funziona sia in Node/Vitest sia offline nel browser (PWA).
 */
import Module, { type Manifold, type ManifoldToplevel, type Mesh } from "manifold-3d";
import type { CrankshaftParamsIR, FabricationPartIR, V2 } from "./types";

let manifoldPromise: Promise<ManifoldToplevel> | null = null;

/** Inizializza (una sola volta) il modulo WASM `manifold-3d`. */
export function initManifold(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (!manifoldPromise) {
    manifoldPromise = Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined).then((wasm) => {
      wasm.setup();
      return wasm;
    });
  }
  return manifoldPromise;
}

export interface StlExportResult {
  readonly stl: Uint8Array;
  readonly triangles: number;
  readonly volumeMm3: number;
  readonly watertight: boolean;
}

function toVec2Array(pts: readonly V2[]): [number, number][] {
  return pts.map(([x, y]) => [x, y]);
}

function maxRadiusOf(pts: readonly V2[]): number {
  let maxR = 1;
  for (const [x, y] of pts) {
    const r = Math.hypot(x, y);
    if (r > maxR) maxR = r;
  }
  return maxR;
}

/**
 * Font vettoriale geometrico a 7 segmenti (cifre `0–9`, `.`, `-`) per estrudere testo
 * leggibile in rilievo (`marker_emboss`) sui provini stampati in STL.
 * Segmenti: a=top, b=top-right, c=bot-right, d=bottom, e=bot-left, f=top-left, g=middle.
 */
const SEG_MAP: Record<string, readonly string[]> = {
  "0": ["a", "b", "c", "d", "e", "f"],
  "1": ["b", "c"],
  "2": ["a", "b", "g", "e", "d"],
  "3": ["a", "b", "g", "c", "d"],
  "4": ["f", "g", "b", "c"],
  "5": ["a", "f", "g", "c", "d"],
  "6": ["a", "f", "e", "d", "c", "g"],
  "7": ["a", "b", "c"],
  "8": ["a", "b", "c", "d", "e", "f", "g"],
  "9": ["a", "b", "c", "d", "f", "g"],
  "-": ["g"],
};

const MIN_EMBOSS_STROKE_MM = 0.8;

function addEmbossedLabel(
  ManifoldCls: ManifoldToplevel["Manifold"],
  solid: Manifold,
  label: string,
  center: V2,
  charHeight: number,
  depth: number,
  baseZ: number,
): Manifold {
  // Tratto almeno 0,8 mm (due linee di estrusione con ugello 0,4 mm) e occhielli aperti ≥ 0,8 mm
  const stroke = Math.max(MIN_EMBOSS_STROKE_MM, charHeight * 0.18);
  const chW = Math.max(charHeight * 0.6, 3 * stroke);
  const pitch = chW + stroke * 1.4;
  const chars = [...label].filter((c) => c === "." || c in SEG_MAP);
  if (chars.length === 0) return solid;

  const totalW = chars.reduce((acc, c) => acc + (c === "." ? stroke * 2.2 : pitch), -stroke * 1.4);
  let cursorX = center[0] - totalW / 2;
  const cy = center[1];
  const halfH = charHeight / 2;
  const zMid = baseZ + depth / 2 - 0.05;
  const pieces: Manifold[] = [];

  const pushBox = (cx: number, y: number, w: number, h: number) => {
    const b = ManifoldCls.cube([w, h, depth + 0.1], true);
    pieces.push(b.translate([cx, y, zMid]));
    b.delete();
  };

  for (const ch of chars) {
    if (ch === ".") {
      pushBox(cursorX + stroke * 0.6, cy - halfH + stroke * 0.6, stroke * 1.2, stroke * 1.2);
      cursorX += stroke * 2.2;
      continue;
    }
    const segs = SEG_MAP[ch] ?? [];
    const xL = cursorX + stroke / 2;
    const xR = cursorX + chW - stroke / 2;
    const xM = cursorX + chW / 2;
    const vLen = halfH + stroke * 0.5;
    for (const s of segs) {
      if (s === "a") pushBox(xM, cy + halfH - stroke / 2, chW, stroke);
      else if (s === "d") pushBox(xM, cy - halfH + stroke / 2, chW, stroke);
      else if (s === "g") pushBox(xM, cy, chW, stroke);
      else if (s === "b") pushBox(xR, cy + halfH / 2, stroke, vLen);
      else if (s === "c") pushBox(xR, cy - halfH / 2, stroke, vLen);
      else if (s === "f") pushBox(xL, cy + halfH / 2, stroke, vLen);
      else if (s === "e") pushBox(xL, cy - halfH / 2, stroke, vLen);
    }
    cursorX += pitch;
  }

  if (pieces.length === 0) return solid;
  const textUnion = ManifoldCls.union(pieces);
  for (const p of pieces) p.delete();
  const next = solid.add(textUnion);
  textUnion.delete();
  solid.delete();
  return next;
}

function buildCrankshaftManifold(
  ManifoldCls: ManifoldToplevel["Manifold"],
  cp: CrankshaftParamsIR,
): Manifold {
  const rMain = cp.diameter_mm / 2;
  const eps = 0.05;
  const pieces: Manifold[] = [];
  let cursor = 0;

  const pushCyl = (x: number, y: number, zMid: number, r: number, len: number) => {
    const c = ManifoldCls.cylinder(len, r, r, 48, true);
    pieces.push(c.translate([x, y, zMid]));
    c.delete();
  };

  for (const th of [...cp.throws].sort((a, b) => a.span_offset_mm[0] - b.span_offset_mm[0])) {
    const [z0, z1] = th.span_offset_mm;
    if (z0 - cursor > 0.1) {
      const jLen = z0 - cursor + eps;
      pushCyl(0, 0, cursor + jLen / 2, rMain, jLen);
    }
    const webT = th.web_thickness_mm;
    const pinR = th.pin_diameter_mm / 2;
    const webW = Math.max(cp.diameter_mm, th.pin_diameter_mm);
    const webL = th.radius_mm + webW;
    const rad = (th.phase_deg * Math.PI) / 180;
    const cx = (th.radius_mm / 2) * Math.cos(rad);
    const cy = (th.radius_mm / 2) * Math.sin(rad);
    for (const zMid of [z0 + webT / 2, z1 - webT / 2]) {
      const b = ManifoldCls.cube([webL, webW, webT + eps], true);
      const rot = b.rotate([0, 0, th.phase_deg]);
      b.delete();
      pieces.push(rot.translate([cx, cy, zMid]));
      rot.delete();
    }
    const pinLen = Math.max(0.5, z1 - z0 - 2 * webT) + 2 * eps;
    pushCyl(
      th.radius_mm * Math.cos(rad),
      th.radius_mm * Math.sin(rad),
      (z0 + z1) / 2,
      pinR,
      pinLen,
    );
    cursor = z1;
  }

  if (cp.length_mm - cursor > 0.1) {
    const jLen = cp.length_mm - cursor + eps;
    pushCyl(0, 0, cp.length_mm - jLen / 2, rMain, jLen);
  }

  const merged = ManifoldCls.union(pieces);
  for (const p of pieces) p.delete();
  return merged;
}

/**
 * Costruisce il solido `Manifold` 3D a partire da una `FabricationPartIR`, applicando
 * estrusione, fori passanti, tasche/canali (`pocket` per camme `positive`), piatto `d_flat`
 * limitato al suo `span_offset_mm`, gole `circlip` e marcatori fisici dei provini
 * (`marker_emboss` con cifre vettoriali leggibili, `marker_notch`).
 */
export async function buildPartManifold(part: FabricationPartIR): Promise<Manifold> {
  const wasm = await initManifold();
  const { CrossSection, Manifold: ManifoldCls } = wasm;

  let solid: Manifold;
  if (part.category === "shaft" && part.crank_params && part.crank_params.throws.length > 0) {
    solid = buildCrankshaftManifold(ManifoldCls, part.crank_params);
  } else {
    const contours: [number, number][][] = [
      toVec2Array(part.outer),
      ...part.holes.map(toVec2Array),
    ];
    const baseSection = new CrossSection(contours, "EvenOdd");
    solid = baseSection.extrude(Math.max(0.2, part.thickness_mm));
    baseSection.delete();
  }

  const shaftMaxR = part.category === "shaft" ? maxRadiusOf(part.outer) : 0;

  for (const op of part.operations) {
    if (op.kind === "boss") {
      const zStart = op.from_z_mm > 0 ? Math.max(0, op.from_z_mm - 0.05) : 0;
      const extrudeH = op.height_mm + (op.from_z_mm - zStart);
      if (extrudeH > 1e-3) {
        const bContours: [number, number][][] = [
          toVec2Array(op.outer),
          ...part.holes.map(toVec2Array),
        ];
        const bSec = new CrossSection(bContours, "EvenOdd");
        const bRaw = bSec.extrude(extrudeH);
        bSec.delete();
        const bMoved = zStart > 0 ? bRaw.translate([0, 0, zStart]) : bRaw;
        if (bMoved !== bRaw) bRaw.delete();
        const next = solid.add(bMoved);
        bMoved.delete();
        solid.delete();
        solid = next;
      }
    } else if (op.kind === "pocket") {
      const pocketContours: [number, number][][] = [toVec2Array(op.outer)];
      if (op.inner) {
        pocketContours.push([...toVec2Array(op.inner)].reverse());
      }
      const pSec = new CrossSection(pocketContours, "EvenOdd");
      const pRaw = pSec.extrude(op.depth_mm + 0.5);
      pSec.delete();
      const pMoved = pRaw.translate([0, 0, op.from_z_mm]);
      pRaw.delete();
      const next = solid.subtract(pMoved);
      pMoved.delete();
      solid.delete();
      solid = next;
    } else if (op.kind === "d_flat" && part.category === "shaft") {
      const [z0, z1] = op.span_offset_mm;
      const spanLen = z1 - z0;
      if (spanLen > 1e-3 && op.flat_depth_mm > 0 && op.flat_depth_mm < shaftMaxR * 1.8) {
        const cutX = shaftMaxR - op.flat_depth_mm;
        const boxW = op.flat_depth_mm + 2.0;
        const boxY = shaftMaxR * 2.4;
        const cut = ManifoldCls.cube([boxW, boxY, spanLen + 0.02], true);
        const moved = cut.translate([cutX + boxW / 2, 0, (z0 + z1) / 2]);
        cut.delete();
        const next = solid.subtract(moved);
        moved.delete();
        solid.delete();
        solid = next;
      }
    } else if (op.kind === "groove" && part.category === "shaft") {
      const innerR = Math.max(0.5, shaftMaxR - op.depth_mm);
      const outerR = shaftMaxR + 1.0;
      const outerC = ManifoldCls.cylinder(op.width_mm, outerR, outerR, 48, true);
      const innerC = ManifoldCls.cylinder(op.width_mm + 1.0, innerR, innerR, 48, true);
      const ring = outerC.subtract(innerC);
      outerC.delete();
      innerC.delete();
      const moved = ring.translate([0, 0, op.axial_offset_mm]);
      ring.delete();
      const next = solid.subtract(moved);
      moved.delete();
      solid.delete();
      solid = next;
    } else if (op.kind === "marker_emboss") {
      solid = addEmbossedLabel(
        ManifoldCls,
        solid,
        op.label,
        op.position,
        op.size_mm,
        op.depth_mm,
        part.thickness_mm,
      );
    } else if (op.kind === "marker_notch") {
      const cut = ManifoldCls.cube([op.size_mm, op.size_mm * 1.4, op.depth_mm + 0.2], true);
      const moved = cut.translate([
        op.position[0],
        op.position[1],
        part.thickness_mm - op.depth_mm / 2 + 0.05,
      ]);
      cut.delete();
      const next = solid.subtract(moved);
      moved.delete();
      solid.delete();
      solid = next;
    }
  }

  return solid;
}

/** Serializza una `Mesh` di `manifold-3d` in formato STL binario standard (little-endian). */
export function meshToBinaryStl(mesh: Mesh, headerText = "Digital Automata STL"): Uint8Array {
  const numTris = Math.floor(mesh.triVerts.length / 3);
  const buffer = new ArrayBuffer(84 + numTris * 50);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(headerText.slice(0, 80));
  bytes.set(headerBytes, 0);
  view.setUint32(80, numTris, true);

  const verts = mesh.vertProperties;
  const stride = mesh.numProp;
  const tris = mesh.triVerts;

  let offset = 84;
  for (let i = 0; i < numTris; i++) {
    const i0 = (tris[i * 3] ?? 0) * stride;
    const i1 = (tris[i * 3 + 1] ?? 0) * stride;
    const i2 = (tris[i * 3 + 2] ?? 0) * stride;

    const ax = verts[i0] ?? 0;
    const ay = verts[i0 + 1] ?? 0;
    const az = verts[i0 + 2] ?? 0;
    const bx = verts[i1] ?? 0;
    const by = verts[i1 + 1] ?? 0;
    const bz = verts[i1 + 2] ?? 0;
    const cx = verts[i2] ?? 0;
    const cy = verts[i2 + 1] ?? 0;
    const cz = verts[i2 + 2] ?? 0;

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    }

    view.setFloat32(offset, nx, true);
    view.setFloat32(offset + 4, ny, true);
    view.setFloat32(offset + 8, nz, true);
    view.setFloat32(offset + 12, ax, true);
    view.setFloat32(offset + 16, ay, true);
    view.setFloat32(offset + 20, az, true);
    view.setFloat32(offset + 24, bx, true);
    view.setFloat32(offset + 28, by, true);
    view.setFloat32(offset + 32, bz, true);
    view.setFloat32(offset + 36, cx, true);
    view.setFloat32(offset + 40, cy, true);
    view.setFloat32(offset + 44, cz, true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return bytes;
}

/** Esporta una `FabricationPartIR` in STL binario watertight tramite `manifold-3d`. */
export async function exportPartToStl(part: FabricationPartIR): Promise<StlExportResult> {
  const solid = await buildPartManifold(part);
  try {
    const status = solid.status();
    const volumeMm3 = solid.volume();
    const mesh = solid.getMesh();
    const triangles = Math.floor(mesh.triVerts.length / 3);
    const stl = meshToBinaryStl(mesh, `Digital Automata - ${part.id}`);
    return {
      stl,
      triangles,
      volumeMm3: Math.round(volumeMm3 * 100) / 100,
      watertight: status === "NoError" && volumeMm3 > 0 && triangles > 0,
    };
  } finally {
    solid.delete();
  }
}
