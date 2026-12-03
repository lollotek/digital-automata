import type { Settings } from "@da/schema";

/**
 * Anteprima statica dello stile line-art (D010) finché la viewport 3D non arriva (M3):
 * un cubo isometrico con gli spigoli nascosti disegnati secondo le Impostazioni.
 */
const S = 90; // lato del cubo in px
const cos30 = Math.cos(Math.PI / 6);
const iso = (x: number, y: number, z: number): [number, number] => [
  (x - y) * cos30 * S,
  ((x + y) * 0.5 - z) * S,
];

// Spigoli: [da, a] in coordinate unitarie; `hidden` se dietro le facce visibili.
const EDGES: { a: [number, number, number]; b: [number, number, number]; hidden: boolean }[] = [
  { a: [1, 0, 0], b: [1, 1, 0], hidden: false },
  { a: [0, 1, 0], b: [1, 1, 0], hidden: false },
  { a: [1, 0, 0], b: [1, 0, 1], hidden: false },
  { a: [0, 1, 0], b: [0, 1, 1], hidden: false },
  { a: [1, 1, 0], b: [1, 1, 1], hidden: false },
  { a: [0, 0, 1], b: [1, 0, 1], hidden: false },
  { a: [0, 0, 1], b: [0, 1, 1], hidden: false },
  { a: [1, 0, 1], b: [1, 1, 1], hidden: false },
  { a: [0, 1, 1], b: [1, 1, 1], hidden: false },
  { a: [0, 0, 0], b: [1, 0, 0], hidden: true },
  { a: [0, 0, 0], b: [0, 1, 0], hidden: true },
  { a: [0, 0, 0], b: [0, 0, 1], hidden: true },
];

export function EdgeStylePreview({ viewport }: { viewport: Settings["viewport"] }) {
  const style = viewport.hidden_edges;
  const hiddenOpacity =
    style === "dashed_translucent" ? viewport.hidden_edge_opacity : style === "hidden" ? 0 : 1;
  const dash = style === "dashed" || style === "dashed_translucent" ? "6 5" : undefined;

  return (
    <svg
      viewBox="-140 -150 280 260"
      className="h-full max-h-80 w-full"
      role="img"
      aria-label="Anteprima dello stile degli spigoli"
      data-testid="edge-preview"
      data-hidden-style={style}
    >
      {EDGES.map(({ a, b, hidden }) => {
        const [x1, y1] = iso(...a);
        const [x2, y2] = iso(...b);
        if (hidden && style === "hidden") return null;
        return (
          <line
            key={`${a.join()}-${b.join()}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={hidden ? viewport.colors.secondary : viewport.colors.line}
            strokeWidth={viewport.line_width}
            strokeLinecap="round"
            strokeDasharray={hidden ? dash : undefined}
            strokeOpacity={hidden ? hiddenOpacity : 1}
            data-hidden={hidden || undefined}
          />
        );
      })}
    </svg>
  );
}
