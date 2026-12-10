/**
 * Anteprima grafica SVG del candidato di sintesi:
 * - per moti scalari (`rotate`, `translate`, `oscillate`): curva desiderata (tratteggiata)
 *   vs ottenuta (piena) sul periodo;
 * - per moti `path`: traiettoria chiusa desiderata vs curva del punto di biella ottenuta,
 *   con schema del 4-bar a θ = 0.
 */
import { type SynthesisCandidate, solveFourBar, type V2 } from "@da/core";

const W = 320;
const H = 160;
const PAD = 22;

export function MotionPreviewSvg({ candidate }: { candidate: SynthesisCandidate }) {
  const preview = candidate.preview;
  if (!preview || preview.thetas.length < 2) return null;

  const isPath = Array.isArray(preview.desired[0]);
  if (isPath) {
    const want = preview.desired as V2[];
    const got = preview.obtained as V2[];
    const allPts: V2[] = [...want, ...got];
    let fourBarPts: Record<string, V2> | null = null;
    if (candidate.mechanism?.kind === "four_bar") {
      const pose = solveFourBar(candidate.mechanism, candidate.mechanism.phase_offset_deg ?? 0);
      if (pose.closed) {
        fourBarPts = pose.points;
        for (const p of Object.values(pose.points)) allPts.push(p);
      }
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const [x, y] of allPts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
    const ox = W / 2 - ((minX + maxX) / 2) * scale;
    const oy = H / 2 + ((minY + maxY) / 2) * scale;
    const toSvg = ([x, y]: V2): string =>
      `${(ox + x * scale).toFixed(1)},${(oy - y * scale).toFixed(1)}`;
    const ptSvg = ([x, y]: V2): [number, number] => [ox + x * scale, oy - y * scale];

    return (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full rounded border border-rule bg-paper"
        aria-label="Anteprima traiettoria 2D"
      >
        <polyline
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.45}
          strokeWidth={1.5}
          strokeDasharray="4 3"
          points={want.map(toSvg).join(" ")}
        />
        <polyline fill="none" stroke="#2563eb" strokeWidth={2} points={got.map(toSvg).join(" ")} />
        {fourBarPts?.O && fourBarPts.A && fourBarPts.B && fourBarPts.G && (
          <g stroke="#475569" strokeWidth={1.2} fill="none">
            <line
              x1={ptSvg(fourBarPts.O)[0]}
              y1={ptSvg(fourBarPts.O)[1]}
              x2={ptSvg(fourBarPts.A)[0]}
              y2={ptSvg(fourBarPts.A)[1]}
            />
            <line
              x1={ptSvg(fourBarPts.A)[0]}
              y1={ptSvg(fourBarPts.A)[1]}
              x2={ptSvg(fourBarPts.B)[0]}
              y2={ptSvg(fourBarPts.B)[1]}
            />
            <line
              x1={ptSvg(fourBarPts.B)[0]}
              y1={ptSvg(fourBarPts.B)[1]}
              x2={ptSvg(fourBarPts.G)[0]}
              y2={ptSvg(fourBarPts.G)[1]}
            />
            {fourBarPts.P && (
              <circle
                cx={ptSvg(fourBarPts.P)[0]}
                cy={ptSvg(fourBarPts.P)[1]}
                r={3}
                fill="#2563eb"
                stroke="none"
              />
            )}
            <circle
              cx={ptSvg(fourBarPts.O)[0]}
              cy={ptSvg(fourBarPts.O)[1]}
              r={2.5}
              fill="#0f172a"
            />
            <circle
              cx={ptSvg(fourBarPts.G)[0]}
              cy={ptSvg(fourBarPts.G)[1]}
              r={2.5}
              fill="#0f172a"
            />
          </g>
        )}
        <text x={8} y={13} className="fill-ink-soft text-[9px]">
          Tratteggiata: voluta · Blu: ottenuta
        </text>
      </svg>
    );
  }

  const thetas = preview.thetas;
  const want = preview.desired as number[];
  const got = preview.obtained as number[];
  const maxTheta = Math.max(1, thetas[thetas.length - 1] ?? 360);
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const v of want) {
    if (v < minY) minY = v;
    if (v > maxY) maxY = v;
  }
  for (const v of got) {
    if (v < minY) minY = v;
    if (v > maxY) maxY = v;
  }
  const spanY = Math.max(1e-3, maxY - minY);
  const mapX = (th: number) => PAD + ((W - 2 * PAD) * th) / maxTheta;
  const mapY = (v: number) => H - PAD - ((H - 2 * PAD) * (v - minY)) / spanY;

  const wantLine = thetas
    .map((th, i) => `${mapX(th).toFixed(1)},${mapY(want[i] ?? 0).toFixed(1)}`)
    .join(" ");
  const gotLine = thetas
    .map((th, i) => `${mapX(th).toFixed(1)},${mapY(got[i] ?? 0).toFixed(1)}`)
    .join(" ");
  const unit = preview.unit === "deg" ? "°" : " mm";

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full rounded border border-rule bg-paper"
      aria-label="Confronto curva desiderata e ottenuta"
    >
      <line
        x1={PAD}
        y1={H - PAD}
        x2={W - PAD}
        y2={H - PAD}
        stroke="currentColor"
        strokeOpacity={0.18}
      />
      <line x1={PAD} y1={PAD} x2={PAD} y2={H - PAD} stroke="currentColor" strokeOpacity={0.18} />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeOpacity={0.45}
        strokeWidth={1.5}
        strokeDasharray="4 3"
        points={wantLine}
      />
      <polyline fill="none" stroke="#2563eb" strokeWidth={2} points={gotLine} />
      <text x={PAD} y={13} className="fill-ink-soft text-[9px]">
        Tratteggiata: voluta · Blu: ottenuta ({Math.round(minY * 10) / 10}…
        {Math.round(maxY * 10) / 10}
        {unit})
      </text>
      <text x={W - PAD} y={H - 6} textAnchor="end" className="fill-ink-soft text-[9px]">
        0° – {Math.round(maxTheta)}°
      </text>
    </svg>
  );
}
