/**
 * Export SVG 1:1 in millimetri (docs/spec.md §3.8, docs/roadmap.md M5).
 * Ogni coordinata dell'IR è espressa in mm; il file usa `width="...mm"`,
 * `height="...mm"` e `viewBox` corrispondente per taglio laser / stampa 1:1.
 */
import type { FabricationPartIR, V2 } from "./types";

interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function partBounds2D(part: FabricationPartIR): Bounds2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (pts: readonly V2[]) => {
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  };
  visit(part.outer);
  for (const h of part.holes) visit(h);
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  return { minX, minY, maxX, maxY };
}

const fmt = (x: number) => (Math.round(x * 1000) / 1000).toString();

function polygonPath(pts: readonly V2[], ox: number, oy: number): string {
  if (pts.length < 2) return "";
  return `${pts
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${fmt(x + ox)} ${fmt(-(y + oy))}`)
    .join(" ")} Z`;
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderPartGroup(part: FabricationPartIR, ox: number, oy: number): string {
  const lines: string[] = [`  <g id="${escapeXml(part.id)}" data-category="${part.category}">`];
  lines.push(
    `    <path d="${polygonPath(part.outer, ox, oy)}" fill="none" stroke="#000000" stroke-width="0.2" />`,
  );
  for (const hole of part.holes) {
    lines.push(
      `    <path d="${polygonPath(hole, ox, oy)}" fill="none" stroke="#0000ff" stroke-width="0.2" />`,
    );
  }
  for (const op of part.operations) {
    if (op.kind === "pocket") {
      lines.push(
        `    <path d="${polygonPath(op.outer, ox, oy)}" fill="none" stroke="#cc0000" stroke-width="0.2" stroke-dasharray="1.5 1" />`,
      );
      if (op.inner) {
        lines.push(
          `    <path d="${polygonPath(op.inner, ox, oy)}" fill="none" stroke="#cc0000" stroke-width="0.2" stroke-dasharray="1.5 1" />`,
        );
      }
    } else if (op.kind === "marker_emboss") {
      const tx = fmt(op.position[0] + ox);
      const ty = fmt(-(op.position[1] + oy));
      lines.push(
        `    <text x="${tx}" y="${ty}" font-family="sans-serif" font-size="${fmt(op.size_mm)}" text-anchor="middle" fill="#cc0000">${escapeXml(op.label)}</text>`,
      );
    } else if (op.kind === "marker_notch") {
      const nx = op.position[0] + ox - op.size_mm / 2;
      const ny = -(op.position[1] + oy) - op.size_mm / 2;
      lines.push(
        `    <rect x="${fmt(nx)}" y="${fmt(ny)}" width="${fmt(op.size_mm)}" height="${fmt(op.size_mm)}" fill="none" stroke="#cc0000" stroke-width="0.2" />`,
      );
    }
  }
  lines.push("  </g>");
  return lines.join("\n");
}

/** Esporta un singolo pezzo dell'IR in SVG 1:1 (mm). */
export function exportPartToSvg(part: FabricationPartIR, marginMm = 4): string {
  return exportSheetToSvg([part], marginMm, marginMm);
}

/**
 * Esporta più pezzi dell'IR disposti su un unico foglio SVG 1:1 (mm) con impaginazione
 * semplice a righe (packing per scaffali).
 */
export function exportSheetToSvg(
  parts: readonly FabricationPartIR[],
  gapMm = 6,
  marginMm = 6,
): string {
  if (parts.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"></svg>\n`;
  }

  const placed: { part: FabricationPartIR; ox: number; oy: number }[] = [];
  const maxRowWidth = 280;
  let curX = marginMm;
  let curY = marginMm;
  let rowH = 0;
  let totalW = marginMm;

  for (const part of parts) {
    const b = partBounds2D(part);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    if (curX > marginMm && curX + w > maxRowWidth) {
      curX = marginMm;
      curY += rowH + gapMm;
      rowH = 0;
    }
    const ox = curX - b.minX;
    // In SVG Y cresce verso il basso, e polygonPath nega Y: mappiamo `maxY` su `curY`.
    const oy = -(curY + b.maxY);
    placed.push({ part, ox, oy });
    curX += w + gapMm;
    if (curX - gapMm + marginMm > totalW) totalW = curX - gapMm + marginMm;
    if (h > rowH) rowH = h;
  }
  const totalH = curY + rowH + marginMm;

  const groups = placed.map(({ part, ox, oy }) => renderPartGroup(part, ox, oy)).join("\n");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(totalW)}mm" height="${fmt(totalH)}mm" viewBox="0 0 ${fmt(totalW)} ${fmt(totalH)}">`,
    groups,
    "</svg>",
    "",
  ].join("\n");
}
