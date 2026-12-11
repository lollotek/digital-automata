/**
 * Adapter opzionale Forma / Sculta WASM (`sculta-3d`, ex `forma-3d`, D014).
 *
 * Consuma lo stesso `FabricationPartIR` generato da `packages/fabrication` (D008: i profili
 * restano calcolati solo in `packages/core`) e lo traduce in uno script `Sculta-Pipe`
 * valutato in WebAssembly per esportare STL, 3MF (per slicer) e anteprime PNG/SVG.
 */
import type { ScultaEngine, ScultaInvariants, WasmSource } from "sculta-3d";
import type { FabricationPartIR, V2 } from "./types";

let scultaPromise: Promise<ScultaEngine> | null = null;
let cachedWasmSource: WasmSource | undefined;

/** Carica e memorizza in cache l'istanza WASM di `sculta-3d` (riprova se il caricamento fallisce). */
export async function initForma(wasmSource?: WasmSource): Promise<ScultaEngine> {
  if (!scultaPromise || wasmSource !== cachedWasmSource) {
    cachedWasmSource = wasmSource;
    scultaPromise = import("sculta-3d")
      .then(({ loadSculta }) => loadSculta(wasmSource))
      .catch((err) => {
        scultaPromise = null;
        cachedWasmSource = undefined;
        throw err;
      });
  }
  return scultaPromise;
}

export interface FormaExportResult {
  readonly ok: boolean;
  readonly script: string;
  readonly watertight: boolean;
  readonly nonManifoldEdges: number;
  readonly boundaryEdges: number;
  readonly degenerateFaces: number;
  readonly triangles: number;
  readonly volumeMm3: number;
  readonly sizeMm: readonly [number, number, number];
  readonly evalMs: number;
  readonly exportStlMs?: number;
  readonly export3mfMs?: number;
  readonly stl?: Uint8Array;
  readonly threemf?: Uint8Array;
  readonly png?: Uint8Array;
  readonly svg?: string;
  readonly warnings: readonly string[];
  readonly error?: string;
}

function fmt(n: number): string {
  const v = Math.abs(n) < 1e-9 ? 0 : n;
  return Number(v.toFixed(4)).toString();
}

function cleanLoop(pts: readonly V2[]): V2[] {
  const out: V2[] = [];
  for (const [x, y] of pts) {
    const prev = out[out.length - 1];
    if (prev && Math.hypot(x - prev[0], y - prev[1]) < 1e-5) continue;
    out.push([x, y]);
  }
  if (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first && last && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-5) {
      out.pop();
    }
  }
  return out;
}

function formatLoop(pts: readonly V2[]): string {
  const clean = cleanLoop(pts);
  return `[${clean.map(([x, y]) => `(${fmt(x)},${fmt(y)})`).join(",")}]`;
}

function maxRadiusOf(pts: readonly V2[]): number {
  let maxR = 1;
  for (const [x, y] of pts) {
    const r = Math.hypot(x, y);
    if (r > maxR) maxR = r;
  }
  return maxR;
}

function escapePipeString(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/**
 * Traduce un singolo `FabricationPartIR` in uno script `Sculta-Pipe` (unità `mm`).
 * La parte esportata finale si chiama sempre `part`.
 */
export function partToFormaPipe(part: FabricationPartIR): string {
  const extrudeOp = part.operations.find((op) => op.kind === "extrude");
  const depth = extrudeOp && extrudeOp.kind === "extrude" ? extrudeOp.depth_mm : part.thickness_mm;

  const lines: string[] = ['units("mm")'];
  const outerStr = formatLoop(part.outer);
  const holeLoops = part.holes.map(cleanLoop).filter((h) => h.length >= 3);
  const holesArg = holeLoops.length > 0 ? `, holes=[${holeLoops.map(formatLoop).join(",")}]` : "";

  lines.push(`part = extrude2d(${outerStr}, 0, ${fmt(depth)}${holesArg})`);

  const outerR = maxRadiusOf(part.outer);

  for (let i = 0; i < part.operations.length; i++) {
    const op = part.operations[i];
    if (!op || op.kind === "extrude") continue;

    if (op.kind === "boss") {
      const z0 = op.from_z_mm > 0 ? Math.max(0, op.from_z_mm - 0.05) : 0;
      const z1 = op.from_z_mm + op.height_mm;
      if (z1 > z0 + 1e-3) {
        const bOuter = formatLoop(op.outer);
        lines.push(`_bs_${i} = extrude2d(${bOuter}, ${fmt(z0)}, ${fmt(z1)}${holesArg})`);
        lines.push(`part = part | add(_bs_${i})`);
      }
    } else if (op.kind === "pocket") {
      const pOuter = formatLoop(op.outer);
      const pInner = op.inner && op.inner.length >= 3 ? `, holes=[${formatLoop(op.inner)}]` : "";
      const z0 = op.from_z_mm;
      const z1 = op.from_z_mm + op.depth_mm + 0.5;
      lines.push(`_pk_${i} = extrude2d(${pOuter}, ${fmt(z0)}, ${fmt(z1)}${pInner})`);
      lines.push(`part = part | cut(_pk_${i})`);
    } else if (op.kind === "groove" && part.category === "shaft") {
      const rIn = Math.max(0.5, outerR - op.depth_mm);
      const rOut = outerR + 1;
      const zCenter = op.axial_offset_mm;
      lines.push(
        `_gr_${i} = pipe(${fmt(rOut)}, ${fmt(rIn)}, ${fmt(op.width_mm)}) | move(0, 0, ${fmt(zCenter)})`,
      );
      lines.push(`part = part | cut(_gr_${i})`);
    } else if (op.kind === "d_flat" && part.category === "shaft") {
      const [z0, z1] = op.span_offset_mm;
      const spanLen = z1 - z0;
      if (spanLen > 1e-3 && op.flat_depth_mm > 0 && op.flat_depth_mm < outerR * 1.8) {
        const cutW = op.flat_depth_mm + 2.0;
        const cutY = outerR * 2.4;
        const cx = outerR - op.flat_depth_mm + cutW / 2;
        const cz = (z0 + z1) / 2;
        lines.push(
          `_df_${i} = box(${fmt(cutW)}, ${fmt(cutY)}, ${fmt(spanLen + 0.02)}) | move(${fmt(cx)}, 0, ${fmt(cz)})`,
        );
        lines.push(`part = part | cut(_df_${i})`);
      }
    } else if (op.kind === "marker_emboss") {
      const [mx, my] = op.position;
      const label = escapePipeString(op.label);
      const zBase = depth - 0.05;
      lines.push(
        `_tx_${i} = text3d("${label}", height=${fmt(op.size_mm)}, depth=${fmt(op.depth_mm + 0.05)}) | move(${fmt(mx)}, ${fmt(my)}, ${fmt(zBase)})`,
      );
      lines.push(`part = part | add(_tx_${i})`);
    } else if (op.kind === "marker_notch") {
      const [mx, my] = op.position;
      const cz = depth - op.depth_mm / 2 + 0.05;
      lines.push(
        `_nt_${i} = box(${fmt(op.size_mm)}, ${fmt(op.size_mm * 1.4)}, ${fmt(op.depth_mm + 0.2)}) | move(${fmt(mx)}, ${fmt(my)}, ${fmt(cz)})`,
      );
      lines.push(`part = part | cut(_nt_${i})`);
    }
  }

  return lines.join("\n");
}

/**
 * Genera lo script `Sculta-Pipe` per un guscio decorativo svuotato con smussi (`bevel` + `shell`),
 * usato nello spike D014 per valutare l'uso di Forma su parti/gusci non meccanici.
 */
export function shelledEnclosurePipe(
  sizeMm: readonly [number, number, number],
  wallMm: number,
  bevelMm: number,
): string {
  const [sx, sy, sz] = sizeMm;
  return [
    'units("mm")',
    `part = box(${fmt(sx)}, ${fmt(sy)}, ${fmt(sz)}) | bevel(vertical, ${fmt(bevelMm)}, segs=2) | shell(${fmt(wallMm)}, open_top=true)`,
  ].join("\n");
}

export interface FormaExportOptions {
  readonly formats?: readonly ("stl" | "3mf" | "png" | "svg")[];
  readonly pngSize?: number;
  readonly wasmSource?: WasmSource;
}

/** Valuta uno script `Sculta-Pipe` in WASM ed esporta i formati richiesti. */
export async function exportPipeWithForma(
  script: string,
  partName = "part",
  opts: FormaExportOptions = {},
): Promise<FormaExportResult> {
  const engine = await initForma(opts.wasmSource);
  const session = engine.createSession();
  const formats = opts.formats ?? ["stl", "3mf"];

  try {
    session.setUnit("mm");
    const t0 = performance.now();
    const obs = session.eval(script, { strict: true, unit: "mm" });
    const evalMs = performance.now() - t0;

    const inv: ScultaInvariants | undefined = obs.parts[partName];
    if (!obs.ok || !inv) {
      return {
        ok: false,
        script,
        watertight: false,
        nonManifoldEdges: -1,
        boundaryEdges: -1,
        degenerateFaces: -1,
        triangles: 0,
        volumeMm3: 0,
        sizeMm: [0, 0, 0],
        evalMs,
        warnings: obs.warnings ?? [],
        error: obs.text || `Parte "${partName}" non prodotta`,
      };
    }

    let stl: Uint8Array | undefined;
    let exportStlMs: number | undefined;
    if (formats.includes("stl")) {
      const ts = performance.now();
      stl = session.exportBytes("stl", { part: partName });
      exportStlMs = performance.now() - ts;
    }

    let threemf: Uint8Array | undefined;
    let export3mfMs: number | undefined;
    if (formats.includes("3mf")) {
      const tm = performance.now();
      threemf = session.exportBytes("3mf", { part: partName });
      export3mfMs = performance.now() - tm;
    }

    let png: Uint8Array | undefined;
    if (formats.includes("png")) {
      png = session.exportViewPngBytes({
        part: partName,
        size: opts.pngSize ?? 384,
        view: "quad",
      });
    }

    let svg: string | undefined;
    if (formats.includes("svg")) {
      svg = session.exportSceneSvg();
    }

    return {
      ok: true,
      script,
      watertight: inv.watertight,
      nonManifoldEdges: inv.non_manifold_edges,
      boundaryEdges: inv.boundary_edges,
      degenerateFaces: inv.degenerate_faces,
      triangles: inv.tris,
      volumeMm3: inv.volume,
      sizeMm: inv.size,
      evalMs,
      exportStlMs,
      export3mfMs,
      stl,
      threemf,
      png,
      svg,
      warnings: obs.warnings ?? [],
    };
  } finally {
    session.free();
  }
}

/** Esporta un `FabricationPartIR` tramite Forma / Sculta WASM. */
export async function exportPartWithForma(
  part: FabricationPartIR,
  opts: FormaExportOptions = {},
): Promise<FormaExportResult> {
  const script = partToFormaPipe(part);
  return exportPipeWithForma(script, "part", opts);
}

/**
 * Estrae tutti i vertici `(x, y, z)` da uno STL binario (o ASCII).
 * Utile per confrontare fedeltà geometrica e scostamento dal profilo 2D tra kernel.
 */
export function readStlVertices(bytes: Uint8Array): [number, number, number][] {
  if (bytes.byteLength < 84) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triCount = view.getUint32(80, true);
  const expectedBinarySize = 84 + triCount * 50;
  if (expectedBinarySize === bytes.byteLength) {
    const verts: [number, number, number][] = [];
    let offset = 84;
    for (let t = 0; t < triCount; t++) {
      offset += 12; // salta normale
      for (let k = 0; k < 3; k++) {
        const x = view.getFloat32(offset, true);
        const y = view.getFloat32(offset + 4, true);
        const z = view.getFloat32(offset + 8, true);
        verts.push([x, y, z]);
        offset += 12;
      }
      offset += 2; // attribute byte count
    }
    return verts;
  }

  // Fallback STL ASCII
  const text = new TextDecoder().decode(bytes);
  const verts: [number, number, number][] = [];
  const re =
    /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  for (const m of text.matchAll(re)) {
    verts.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  return verts;
}

function pointToSegmentDist2D(p: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function pointToLoopBoundaryDist2D(p: V2, loop: readonly V2[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    if (!a || !b) continue;
    const d = pointToSegmentDist2D(p, a, b);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Calcola lo scostamento massimo (mm) dei vertici di contorno sul fondo (`z ≈ 0`) dello STL
 * rispetto al profilo 2D dell'IR (`outer` + `holes`).
 * Verifica bidirezionale: per ogni vertice IR controlla la distanza dal vertice STL più vicino
 * sul piano `z ≈ 0`.
 */
export function measureProfileDeviationMm(
  stlBytes: Uint8Array,
  part: FabricationPartIR,
): { readonly irToMeshMaxMm: number; readonly meshBoundaryToIrMaxMm: number } {
  const verts = readStlVertices(stlBytes);
  if (verts.length === 0) {
    return {
      irToMeshMaxMm: Number.POSITIVE_INFINITY,
      meshBoundaryToIrMaxMm: Number.POSITIVE_INFINITY,
    };
  }
  let minZ = Number.POSITIVE_INFINITY;
  for (const v of verts) {
    if (v[2] < minZ) minZ = v[2];
  }
  const bottom2d: V2[] = [];
  for (const [x, y, z] of verts) {
    if (Math.abs(z - minZ) <= 1e-3) {
      bottom2d.push([x, y]);
    }
  }
  const loops = [cleanLoop(part.outer), ...part.holes.map(cleanLoop)].filter((l) => l.length >= 3);

  // 1) Ogni punto del profilo IR deve essere coperto dalla mesh (distanza IR -> mesh)
  let irToMeshMaxMm = 0;
  for (const loop of loops) {
    for (const [px, py] of loop) {
      let best = Number.POSITIVE_INFINITY;
      for (const [mx, my] of bottom2d) {
        const d = Math.hypot(px - mx, py - my);
        if (d < best) best = d;
      }
      if (best > irToMeshMaxMm) irToMeshMaxMm = best;
    }
  }

  // 2) Ogni vertice della mesh sul fondo deve trovarsi sul contorno IR (nessuna deriva)
  let meshBoundaryToIrMaxMm = 0;
  for (const p of bottom2d) {
    let best = Number.POSITIVE_INFINITY;
    for (const loop of loops) {
      const d = pointToLoopBoundaryDist2D(p, loop);
      if (d < best) best = d;
    }
    if (best > meshBoundaryToIrMaxMm) meshBoundaryToIrMaxMm = best;
  }

  return { irToMeshMaxMm, meshBoundaryToIrMaxMm };
}
