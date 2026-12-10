/**
 * Export DXF 1:1 in millimetri tramite `@tarikjabiri/dxf` (docs/architecture.md §2.1, M5).
 * Layer dedicati: `CUT_OUTER` (contorni esterni), `CUT_INNER` (fori), `ENGRAVE` (canali/marcatori).
 */
import { Colors, DxfWriter, LWPolylineFlags, point2d, point3d, Units } from "@tarikjabiri/dxf";
import type { FabricationPartIR, V2 } from "./types";

function partBounds2D(part: FabricationPartIR) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of part.outer) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  return { minX, minY, maxX, maxY };
}

function addClosedPoly(
  dxf: DxfWriter,
  pts: readonly V2[],
  ox: number,
  oy: number,
  layerName: string,
): void {
  if (pts.length < 3) return;
  dxf.addLWPolyline(
    pts.map(([x, y]) => ({ point: point2d(x + ox, y + oy) })),
    { flags: LWPolylineFlags.Closed, layerName },
  );
}

/** Esporta un singolo pezzo dell'IR in DXF 1:1 (mm). */
export function exportPartToDxf(part: FabricationPartIR): string {
  return exportSheetToDxf([part], 6);
}

/** Esporta più pezzi dell'IR su un unico foglio DXF 1:1 (mm). */
export function exportSheetToDxf(parts: readonly FabricationPartIR[], gapMm = 6): string {
  const dxf = new DxfWriter();
  dxf.setUnits(Units.Millimeters);
  dxf.addLayer("CUT_OUTER", Colors.White, "Continuous");
  dxf.addLayer("CUT_INNER", Colors.Blue, "Continuous");
  dxf.addLayer("ENGRAVE", Colors.Red, "Continuous");

  const maxRowWidth = 280;
  let curX = 0;
  let curY = 0;
  let rowH = 0;

  for (const part of parts) {
    const b = partBounds2D(part);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    if (curX > 0 && curX + w > maxRowWidth) {
      curX = 0;
      curY += rowH + gapMm;
      rowH = 0;
    }
    const ox = curX - b.minX;
    const oy = curY - b.minY;

    addClosedPoly(dxf, part.outer, ox, oy, "CUT_OUTER");
    for (const hole of part.holes) {
      addClosedPoly(dxf, hole, ox, oy, "CUT_INNER");
    }
    for (const op of part.operations) {
      if (op.kind === "pocket") {
        addClosedPoly(dxf, op.outer, ox, oy, "ENGRAVE");
        if (op.inner) addClosedPoly(dxf, op.inner, ox, oy, "ENGRAVE");
      } else if (op.kind === "marker_emboss") {
        dxf.addText(point3d(op.position[0] + ox, op.position[1] + oy, 0), op.size_mm, op.label, {
          layerName: "ENGRAVE",
        });
      } else if (op.kind === "marker_notch") {
        const hs = op.size_mm / 2;
        const cx = op.position[0] + ox;
        const cy = op.position[1] + oy;
        addClosedPoly(
          dxf,
          [
            [cx - hs, cy - hs],
            [cx + hs, cy - hs],
            [cx + hs, cy + hs],
            [cx - hs, cy + hs],
          ],
          0,
          0,
          "ENGRAVE",
        );
      }
    }

    curX += w + gapMm;
    if (h > rowH) rowH = h;
  }

  return dxf.stringify();
}
