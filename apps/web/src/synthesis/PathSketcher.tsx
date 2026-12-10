/**
 * Editor SVG interattivo per disegnare e modificare una traiettoria chiusa `path`
 * nel piano locale `[u, v]` (mm): drag dei punti di controllo, click per aggiungere,
 * preset pronti (passo camminata, ovale, ellisse).
 */
import type { V2 } from "@da/core";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export const PATH_PRESETS: Record<string, { label: string; points: V2[] }> = {
  walk: {
    label: "Passo camminata",
    points: [
      [22, -8],
      [16, -9],
      [10, -9],
      [6, -7],
      [8, -2],
      [14, 1],
      [21, 0],
      [25, -4],
    ],
  },
  oval: {
    label: "Ovale",
    points: [
      [24, 0],
      [21, 6],
      [14, 8],
      [7, 6],
      [4, 0],
      [7, -6],
      [14, -8],
      [21, -6],
    ],
  },
  dcurve: {
    label: "Curva a D",
    points: [
      [22, -6],
      [14, -6],
      [6, -6],
      [6, 0],
      [10, 6],
      [18, 6],
      [24, 1],
    ],
  },
};

const W = 280;
const H = 190;
// Finestra fissa in mm: u ∈ [-10, 45], v ∈ [-20, 20].
const U_MIN = -10;
const U_MAX = 45;
const V_MIN = -20;
const V_MAX = 20;

const toSvgX = (u: number) => ((u - U_MIN) / (U_MAX - U_MIN)) * W;
const toSvgY = (v: number) => H - ((v - V_MIN) / (V_MAX - V_MIN)) * H;
const fromSvgX = (x: number) => Math.round((U_MIN + (x / W) * (U_MAX - U_MIN)) * 2) / 2;
const fromSvgY = (y: number) => Math.round((V_MIN + ((H - y) / H) * (V_MAX - V_MIN)) * 2) / 2;

export function PathSketcher({
  points,
  onChange,
}: {
  points: V2[];
  onChange: (next: V2[]) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const clientToUV = (clientX: number, clientY: number): V2 => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    const x = Math.max(0, Math.min(W, ((clientX - rect.left) / rect.width) * W));
    const y = Math.max(0, Math.min(H, ((clientY - rect.top) / rect.height) * H));
    return [fromSvgX(x), fromSvgY(y)];
  };

  const closedPoints = points.length >= 2 ? [...points, points[0] as V2] : points;

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs text-ink-soft">Preset:</span>
        {Object.entries(PATH_PRESETS).map(([key, preset]) => (
          <Button
            key={key}
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onChange(preset.points.map((p) => [p[0], p[1]]))}
            data-testid={`path-preset-${key}`}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full cursor-crosshair select-none rounded border border-rule bg-paper"
        aria-label="Editor traiettoria 2D"
        onPointerMove={(e) => {
          if (dragIdx === null) return;
          const pt = clientToUV(e.clientX, e.clientY);
          const next = points.map((p, i) => (i === dragIdx ? pt : p));
          onChange(next);
        }}
        onPointerUp={() => setDragIdx(null)}
        onPointerLeave={() => setDragIdx(null)}
        onDoubleClick={(e) => {
          const pt = clientToUV(e.clientX, e.clientY);
          onChange([...points, pt]);
        }}
      >
        {/* Assi u, v con origine sull'albero */}
        <line
          x1={0}
          y1={toSvgY(0)}
          x2={W}
          y2={toSvgY(0)}
          stroke="currentColor"
          strokeOpacity={0.15}
        />
        <line
          x1={toSvgX(0)}
          y1={0}
          x2={toSvgX(0)}
          y2={H}
          stroke="currentColor"
          strokeOpacity={0.15}
        />
        <circle cx={toSvgX(0)} cy={toSvgY(0)} r={3} fill="#64748b" />
        <text x={toSvgX(0) + 5} y={toSvgY(0) - 4} className="fill-ink-soft text-[9px]">
          O (albero)
        </text>

        <polyline
          fill="none"
          stroke="#0f172a"
          strokeWidth={1.6}
          points={closedPoints
            .map(([u, v]) => `${toSvgX(u).toFixed(1)},${toSvgY(v).toFixed(1)}`)
            .join(" ")}
        />
        {points
          .map((pt, idx) => ({ id: `pt-${idx}`, u: pt[0], v: pt[1], idx }))
          .map(({ id, u, v, idx }) => (
            <circle
              key={id}
              cx={toSvgX(u)}
              cy={toSvgY(v)}
              r={4.5}
              fill={dragIdx === idx ? "#2563eb" : "#ffffff"}
              stroke="#2563eb"
              strokeWidth={1.6}
              className="cursor-grab"
              onPointerDown={(e) => {
                e.stopPropagation();
                setDragIdx(idx);
              }}
            />
          ))}
      </svg>
      <p className="text-[11px] text-ink-soft">
        Trascina i punti per modellare la traiettoria chiusa (doppio clic per aggiungere un punto).
        Punti: {points.length}.
      </p>
    </div>
  );
}
