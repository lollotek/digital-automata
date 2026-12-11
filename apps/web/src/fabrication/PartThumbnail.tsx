/**
 * Miniatura SVG inline *line-art* per le card di `ExportDialog` (M7).
 * Funziona 100% offline leggendo direttamente `outer`, `holes`, `operations` e `bevel_params` dell'IR.
 */
import type { FabricationPartIR, V2 } from "@da/fabrication";

function loopToPath(pts: readonly V2[]): string {
  if (pts.length < 2) return "";
  const parts = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${(-y).toFixed(2)}`);
  return `${parts.join(" ")} Z`;
}

function computePlanarBounds(part: FabricationPartIR): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (pts: readonly V2[]) => {
    for (const [x, y] of pts) {
      const py = -y;
      if (x < minX) minX = x;
      if (py < minY) minY = py;
      if (x > maxX) maxX = x;
      if (py > maxY) maxY = py;
    }
  };
  visit(part.outer);
  for (const h of part.holes) visit(h);
  for (const op of part.operations) {
    if (op.kind === "boss" || op.kind === "pocket") visit(op.outer);
  }
  if (!Number.isFinite(minX)) return { minX: -5, minY: -5, maxX: 5, maxY: 5 };
  return { minX, minY, maxX, maxY };
}

function ShaftThumbnail({ part }: { part: FabricationPartIR }) {
  const length = Math.max(1, part.thickness_mm);
  let maxR = 1;
  for (const [x, y] of part.outer) {
    const r = Math.hypot(x, y);
    if (r > maxR) maxR = r;
  }
  // Comprime leggermente il rapporto d'aspetto sugli alberi lunghi per renderli leggibili in 48×48
  const visH = Math.max(maxR * 2, length * 0.22);
  const halfH = visH / 2;
  const padX = length * 0.08;
  const padY = visH * 0.45;
  const viewBox = `${(-padX).toFixed(2)} ${(-halfH - padY).toFixed(2)} ${(length + 2 * padX).toFixed(2)} ${(visH + 2 * padY).toFixed(2)}`;

  const flatDepthRatio = (d: number) => Math.min(0.42, Math.max(0.14, d / (maxR * 2)));

  return (
    <svg
      viewBox={viewBox}
      className="size-12 shrink-0 rounded border border-rule bg-white"
      aria-hidden="true"
      data-testid={`export-thumb-${part.id}`}
    >
      {/* Asse centrale */}
      <line
        x1={-padX * 0.5}
        y1={0}
        x2={length + padX * 0.5}
        y2={0}
        className="stroke-ink-soft/45"
        strokeWidth={0.7}
        strokeDasharray="2 1.5"
        vectorEffect="non-scaling-stroke"
      />
      {/* Corpo albero */}
      <rect
        x={0}
        y={-halfH}
        width={length}
        height={visH}
        rx={visH * 0.08}
        className="fill-muted/70 stroke-ink"
        strokeWidth={1.1}
        vectorEffect="non-scaling-stroke"
      />
      {/* Operazioni d_flat e gole circlip */}
      {part.operations.map((op) => {
        if (op.kind === "d_flat") {
          const [z0, z1] = op.span_offset_mm;
          const span = Math.max(0, z1 - z0);
          if (span <= 0) return null;
          const h = visH * flatDepthRatio(op.flat_depth_mm);
          return (
            <rect
              key={`df-${z0}-${z1}`}
              x={z0}
              y={-halfH}
              width={span}
              height={h}
              className="fill-ink/15 stroke-ink"
              strokeWidth={0.9}
              vectorEffect="non-scaling-stroke"
            />
          );
        }
        if (op.kind === "groove") {
          const w = Math.max(op.width_mm, length * 0.03);
          const d = Math.max(visH * 0.16, (op.depth_mm / (maxR * 2)) * visH);
          const x0 = op.axial_offset_mm - w / 2;
          return (
            <g key={`gr-${op.axial_offset_mm}-${op.width_mm}`}>
              <rect
                x={x0}
                y={-halfH}
                width={w}
                height={d}
                className="fill-white stroke-ink"
                strokeWidth={0.9}
                vectorEffect="non-scaling-stroke"
              />
              <rect
                x={x0}
                y={halfH - d}
                width={w}
                height={d}
                className="fill-white stroke-ink"
                strokeWidth={0.9}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        }
        return null;
      })}
    </svg>
  );
}

function BevelThumbnail({ part }: { part: FabricationPartIR }) {
  const bp = part.bevel_params;
  const outerR = bp?.tip_radius_mm ?? 12;
  const shrink = bp
    ? Math.max(0.35, (bp.cone_distance_mm - bp.face_width_mm) / bp.cone_distance_mm)
    : 0.65;
  // Cerchio della punta mai oltre il piede al tallone: con fasce strette coprirebbe i denti
  const rootR = bp?.heel_profile_mm.length
    ? Math.min(...bp.heel_profile_mm.map(([x, y]) => Math.hypot(x, y)))
    : outerR;
  const innerR = Math.min(outerR * shrink, rootR * 0.95);
  const pad = outerR * 0.18;
  const side = (outerR + pad) * 2;
  const viewBox = `${(-outerR - pad).toFixed(2)} ${(-outerR - pad).toFixed(2)} ${side.toFixed(2)} ${side.toFixed(2)}`;
  const borePath = part.holes[0] ? loopToPath(part.holes[0]) : "";

  // Denti veri al tallone (contorno del core proiettato sul piano della ruota, D008)
  const heelPath = bp ? loopToPath(bp.heel_profile_mm.map(([x, y]) => [x, y] as V2)) : "";

  return (
    <svg
      viewBox={viewBox}
      className="size-12 shrink-0 rounded border border-rule bg-white"
      aria-hidden="true"
      data-testid={`export-thumb-${part.id}`}
    >
      {/* Dentatura al tallone (o cerchio d'ingombro se manca il profilo) */}
      {heelPath ? (
        <path
          d={heelPath}
          className="fill-muted/70 stroke-ink"
          strokeWidth={1.1}
          vectorEffect="non-scaling-stroke"
        />
      ) : (
        <circle
          cx={0}
          cy={0}
          r={outerR}
          className="fill-muted/70 stroke-ink"
          strokeWidth={1.1}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {/* Corona interna (punta del cono) */}
      <circle
        cx={0}
        cy={0}
        r={innerR}
        className="fill-white/85 stroke-ink"
        strokeWidth={0.95}
        vectorEffect="non-scaling-stroke"
      />
      {/* Foro calibrato (tondo o a D) */}
      {borePath && (
        <path
          d={borePath}
          className="fill-white stroke-ink"
          strokeWidth={1.0}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}

export function PartThumbnail({ part }: { part: FabricationPartIR }) {
  if (part.category === "shaft") {
    return <ShaftThumbnail part={part} />;
  }
  if (part.category === "bevel_gear") {
    return <BevelThumbnail part={part} />;
  }

  const b = computePlanarBounds(part);
  const w = Math.max(1, b.maxX - b.minX);
  const h = Math.max(1, b.maxY - b.minY);
  const side = Math.max(w, h);
  const pad = side * 0.14;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const viewBox = `${(cx - side / 2 - pad).toFixed(2)} ${(cy - side / 2 - pad).toFixed(2)} ${(side + 2 * pad).toFixed(2)} ${(side + 2 * pad).toFixed(2)}`;

  const mainPath = [loopToPath(part.outer), ...part.holes.map(loopToPath)]
    .filter(Boolean)
    .join(" ");

  return (
    <svg
      viewBox={viewBox}
      className="size-12 shrink-0 rounded border border-rule bg-white"
      aria-hidden="true"
      data-testid={`export-thumb-${part.id}`}
    >
      {/* Corpo principale + fori */}
      {mainPath && (
        <path
          d={mainPath}
          fillRule="evenodd"
          className="fill-muted/70 stroke-ink"
          strokeWidth={1.1}
          vectorEffect="non-scaling-stroke"
        />
      )}

      {/* Dettagli 3D/2.5D visibili in pianta: mozzi/flange, tasche/canali, marcatori */}
      {part.operations.map((op) => {
        if (op.kind === "boss") {
          const d = loopToPath(op.outer);
          return d ? (
            <path
              key={`boss-${op.from_z_mm}-${op.height_mm}`}
              d={d}
              className="fill-none stroke-ink-soft"
              strokeWidth={0.9}
              strokeDasharray="2 1.5"
              vectorEffect="non-scaling-stroke"
            />
          ) : null;
        }
        if (op.kind === "pocket") {
          const d = [loopToPath(op.outer), op.inner ? loopToPath(op.inner) : ""]
            .filter(Boolean)
            .join(" ");
          return d ? (
            <path
              key={`pk-${op.from_z_mm}-${op.depth_mm}`}
              d={d}
              fillRule="evenodd"
              className="fill-ink/12 stroke-ink-soft"
              strokeWidth={0.85}
              vectorEffect="non-scaling-stroke"
            />
          ) : null;
        }
        if (op.kind === "marker_emboss" || op.kind === "marker_notch") {
          const s = Math.max(op.size_mm * 0.7, side * 0.035);
          return (
            <rect
              key={`mk-${op.kind}-${op.position[0]}-${op.position[1]}-${op.label}`}
              x={op.position[0] - s / 2}
              y={-op.position[1] - s / 2}
              width={s}
              height={s}
              className={op.kind === "marker_emboss" ? "fill-ink/35" : "fill-white stroke-ink"}
              strokeWidth={0.6}
              vectorEffect="non-scaling-stroke"
            />
          );
        }
        return null;
      })}
    </svg>
  );
}
