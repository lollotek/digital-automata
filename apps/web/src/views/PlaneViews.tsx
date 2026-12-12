/**
 * Vista 2D per piano (SVG): un disegno per ogni piano di meccanismi o coppia
 * cilindrica, alla posa dell'angolo θ della timeline. `u` a destra, `v` in alto.
 */
import {
  camProfile2D,
  crankAngleDeg,
  GRASHOF_LABELS,
  type ProjectReport,
  type RackPinionDerived,
  rackDisplacementFromAngle,
  rackEngagementMargin,
  rackProfile2D,
  rackProfileCenterU,
  resolveShaftAngleDeg,
  resolveShaftDeltaAngleDeg,
  type SpurDerived,
  solvePlanar,
  solveRadialCam,
  solveWave,
  spurGearProfile,
  spurPairPlane,
  toNumber,
  transmissionAngleDeg,
  type V2,
} from "@da/core";
import type { Automa, Settings } from "@da/schema";
import { cn } from "cn";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { KIND_LABELS, MEMBER_LABELS } from "../editor/labels";
import { useProject } from "../project/store";
import { useSettings } from "../settings/store";
import { useTimeline } from "../timeline/store";
import {
  type Bounds,
  camShapes,
  couplerTrace,
  type DrawableMechanism,
  isDrawable,
  isPlanarMechanism,
  listPlanes,
  mechanismBounds,
  mechanismShapes,
  type PlaneInfo,
  planeForPath,
  type Role,
  type Shape,
  type Trace,
  viewBox,
  waveShapes,
} from "./scene";

type Colors = Settings["viewport"]["colors"];
type Spur = Extract<Automa["transmissions"][number], { kind: "spur_pair" }>;
type Rack = Extract<Automa["transmissions"][number], { kind: "rack_pinion" }>;

const fmt = (x: number, digits = 1) =>
  x.toLocaleString("it-IT", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const mod360 = (x: number) => ((x % 360) + 360) % 360;

export function PlaneViews({ report }: { report: ProjectReport }) {
  const data = report.data;
  const planes = useMemo(() => (data ? listPlanes(data) : []), [data]);
  const selection = useProject((s) => s.selection);
  const [chosen, setChosen] = useState<string | null>(null);

  // Selezionando un meccanismo o una trasmissione nell'editor si apre il suo piano.
  useEffect(() => {
    const plane = planeForPath(planes, selection);
    if (plane) setChosen(plane.key);
  }, [selection, planes]);

  if (!data || !report.graph) {
    return (
      <p className="m-auto max-w-sm text-center text-sm text-ink-soft" data-testid="plane-empty">
        Il progetto non rispetta lo schema: correggi gli errori indicati per vedere i piani.
      </p>
    );
  }
  const current =
    planes.find((p) => p.key === chosen) ??
    planes.find((p) => p.kind !== "unavailable") ??
    planes[0];

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <nav className="flex flex-wrap gap-1 border-b border-rule px-3 py-2" aria-label="Piani">
        {planes.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setChosen(p.key)}
            aria-pressed={p.key === current?.key}
            title={p.note ?? p.detail}
            data-testid={`plane-tab-${p.key}`}
            className={cn(
              "rounded-md border px-2 py-0.5 text-xs",
              p.key === current?.key
                ? "border-highlight bg-highlight/10 text-ink"
                : "border-rule text-ink-soft hover:text-ink",
              p.kind === "unavailable" && "border-dashed",
            )}
          >
            {p.label}
          </button>
        ))}
        {planes.length === 0 && (
          <span className="text-xs text-ink-soft">Nessun meccanismo né trasmissione.</span>
        )}
      </nav>
      {current && <PlaneView report={report} plane={current} />}
    </div>
  );
}

function PlaneView({ report, plane }: { report: ProjectReport; plane: PlaneInfo }) {
  const viewport = useSettings((s) => s.settings.viewport);
  return (
    <section
      className="relative flex min-h-0 flex-1 flex-col"
      aria-label={`Piano ${plane.label}`}
      data-testid="plane-view"
      data-plane={plane.key}
    >
      <p className="px-3 pt-2 text-xs text-ink-soft">{plane.detail}</p>
      {plane.kind === "mechanisms" && (
        <MechanismPlane report={report} plane={plane} viewport={viewport} />
      )}
      {plane.kind === "spur_pair" && plane.transmissionId && (
        <SpurPlane report={report} id={plane.transmissionId} viewport={viewport} />
      )}
      {plane.kind === "rack_pinion" && plane.transmissionId && (
        <RackPlane report={report} id={plane.transmissionId} viewport={viewport} />
      )}
      {plane.kind === "unavailable" && (
        <p className="m-auto text-sm text-ink-soft" data-testid="plane-note">
          {plane.note}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Meccanismi
// ---------------------------------------------------------------------------

function MechanismPlane({
  report,
  plane,
  viewport,
}: {
  report: ProjectReport;
  plane: PlaneInfo;
  viewport: Settings["viewport"];
}) {
  const data = report.data as Automa;
  const graph = report.graph as NonNullable<ProjectReport["graph"]>;
  const theta = useTimeline((s) => s.thetaDeg);
  const minMuSetting = useSettings((s) => s.settings.simulation.transmission_angle_min_deg);
  const pressureWarnSetting = useSettings((s) => s.settings.simulation.pressure_angle_warn_deg);
  const minMu = data.simulation_overrides?.transmission_angle_min_deg ?? minMuSetting;
  const pressureWarn = data.simulation_overrides?.pressure_angle_warn_deg ?? pressureWarnSetting;

  const mechanisms = useMemo(
    () =>
      plane.mechanismIds
        .map((id) => data.mechanisms.find((m) => m.id === id))
        .filter((m): m is DrawableMechanism => m !== undefined && isDrawable(m)),
    [data, plane.mechanismIds],
  );
  const shaftRadius =
    (data.shafts.find((s) => s.id === mechanisms[0]?.shaft_id)?.diameter ?? 0) / 2;

  // Profili camma, ingombro e traiettorie non dipendono da θ: si calcolano una volta per progetto.
  const fixed = useMemo(() => {
    let bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    const traces: Trace[] = [];
    const camProfiles = new Map<string, V2[]>();
    for (const m of mechanisms) {
      const prof = m.kind === "radial_cam" ? camProfile2D(m, 360).profile : undefined;
      if (prof) camProfiles.set(m.id, prof);
      const b = mechanismBounds(m, shaftRadius, 5, prof);
      bounds = [
        Math.min(bounds[0], b[0]),
        Math.min(bounds[1], b[1]),
        Math.max(bounds[2], b[2]),
        Math.max(bounds[3], b[3]),
      ];
      traces.push(...couplerTrace(m));
    }
    return { bounds, traces, camProfiles };
  }, [mechanisms, shaftRadius]);

  const states = mechanisms.map((m) => {
    const phi = crankAngleDeg(graph, m, theta, data);
    if (phi === null) return { m, phi, pose: null, camPose: null, wavePose: null };
    if (m.kind === "radial_cam") {
      return { m, phi, pose: null, camPose: solveRadialCam(m, phi), wavePose: null };
    }
    if (m.kind === "multi_phase_wave") {
      return { m, phi, pose: null, camPose: null, wavePose: solveWave(m, phi) };
    }
    return {
      m,
      phi,
      pose: isPlanarMechanism(m) ? solvePlanar(m, phi) : null,
      camPose: null,
      wavePose: null,
    };
  });
  const box = viewBox(fixed.bounds);
  const shapes: Shape[] = [
    ...fixed.traces.map((t): Shape => ({ kind: "poly", ...t, role: "trace" })),
    ...states.flatMap(({ m, phi, pose }) => {
      if (phi === null) return [];
      if (m.kind === "radial_cam") {
        const prof = fixed.camProfiles.get(m.id) ?? [];
        return camShapes(m, phi, prof, shaftRadius);
      }
      if (m.kind === "multi_phase_wave") return waveShapes(m, phi, shaftRadius);
      return pose && isPlanarMechanism(m) ? mechanismShapes(m, pose, shaftRadius) : [];
    }),
  ];

  return (
    <>
      <PlaneSvg box={box} viewport={viewport}>
        <Shapes
          shapes={shapes}
          colors={viewport.colors}
          lineWidth={viewport.line_width}
          unit={unitOf(box)}
        />
      </PlaneSvg>
      <div className="grid gap-1 border-t border-rule px-3 py-2 text-xs">
        {states.map(({ m, phi, pose, camPose, wavePose }) => {
          const derived = report.derived?.mechanisms.find((d) => d.id === m.id);
          const mu = pose ? transmissionAngleDeg(pose) : null;
          const muBad = mu !== null && (mu < minMu || mu > 180 - minMu);
          const range = derived?.four_bar?.transmission_angle_deg;
          const alphaBad = camPose !== null && Math.abs(camPose.pressureAngleDeg) > pressureWarn;
          return (
            <div
              key={m.id}
              className="flex flex-wrap items-baseline gap-x-3"
              data-testid={`plane-info-${m.id}`}
            >
              <span className="font-medium text-ink">{m.id}</span>
              <span className="text-ink-soft">{KIND_LABELS[m.kind]}</span>
              {phi === null ? (
                <span className="text-alarm">albero non mosso dal drive principale</span>
              ) : (
                <span>
                  {m.kind === "radial_cam" ? "camma" : "manovella"} {fmt(mod360(phi))}°
                </span>
              )}
              {((pose && !pose.closed) ||
                (camPose && !camPose.valid) ||
                (wavePose && !wavePose.closed)) && (
                <span className="text-alarm" data-testid="not-closing">
                  non si chiude a questo θ
                </span>
              )}
              {derived?.four_bar && (
                <span data-testid="grashof">{GRASHOF_LABELS[derived.four_bar.class]}</span>
              )}
              {camPose && (
                <>
                  <span data-testid="cam-lift">
                    alzata {fmt(camPose.lift, 2)}
                    {m.kind === "radial_cam" && m.follower.motion === "oscillating" ? "°" : " mm"}
                  </span>
                  <span className={alphaBad ? "text-alarm" : undefined} data-testid="cam-pressure">
                    α = {fmt(Math.abs(camPose.pressureAngleDeg))}°
                  </span>
                  <span className="text-ink-soft">fase {camPose.phaseLaw}</span>
                </>
              )}
              {wavePose && m.kind === "multi_phase_wave" && (
                <span className="text-ink-soft" data-testid="wave-segments">
                  {m.segment_count} stadi · passo {fmt(m.phase_step_deg, 0)}°
                </span>
              )}
              {mu !== null && (
                <span className={muBad ? "text-alarm" : undefined} data-testid="mu-current">
                  μ = {fmt(mu)}°
                </span>
              )}
              {range && (
                <span className="text-ink-soft" data-testid="mu-range">
                  μ {fmt(range[0])}°–{fmt(range[1])}° (soglia {fmt(minMu, 0)}°–
                  {fmt(180 - minMu, 0)}°)
                </span>
              )}
              {pose &&
                Object.entries(pose.members)
                  .filter(([name, v]) => name !== "crank" && typeof v.value === "number")
                  .map(([name, v]) => (
                    <span key={name} className="text-ink-soft">
                      {MEMBER_LABELS[name] ?? name} {fmt(v.value as number)}
                      {name === "slider" || name === "follower" ? " mm" : "°"}
                    </span>
                  ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Coppia cilindrica
// ---------------------------------------------------------------------------

function SpurPlane({
  report,
  id,
  viewport,
}: {
  report: ProjectReport;
  id: string;
  viewport: Settings["viewport"];
}) {
  const data = report.data as Automa;
  const graph = report.graph as NonNullable<ProjectReport["graph"]>;
  const theta = useTimeline((s) => s.thetaDeg);
  const t = data.transmissions.find((x): x is Spur => x.id === id && x.kind === "spur_pair");
  const geometry = report.transmissions?.spur.get(id);
  const derived = report.derived?.transmissions.find(
    (d): d is SpurDerived => d.id === id && d.kind === "spur_pair",
  );
  const driver = data.shafts.find((s) => s.id === t?.driver_shaft_id);
  const driven = data.shafts.find((s) => s.id === t?.driven_shaft_id);
  const plane = t && driver && driven ? spurPairPlane(t, driver, driven) : null;
  const backlash = derived?.backlash_circular ?? 0;

  const profiles = useMemo(() => {
    if (!geometry) return null;
    try {
      return geometry.gears.map((g) => spurGearProfile(g, { backlash: backlash / 2 }));
    } catch {
      return null; // dente impossibile: già segnalato dalla diagnostica
    }
  }, [geometry, backlash]);

  if (!t || !geometry || !plane || !driver || !driven) {
    return (
      <p className="m-auto text-sm text-ink-soft" data-testid="plane-note">
        Coppia non disegnabile: vedi la diagnostica.
      </p>
    );
  }
  const [g1, g2] = geometry.gears;
  const shaftAngle = (shaftId: string) => resolveShaftAngleDeg(data, graph, shaftId, theta) ?? 0;
  const a1 = shaftAngle(driver.id);
  const a2 = shaftAngle(driven.id) * plane.drivenSense;
  const c2: V2 = [plane.shaftDistance, 0];
  // A θ = 0 il dente 0 del motore punta verso il condotto, dove il condotto ha un vano.
  const rest2 = 180 + 180 / g2.teeth;
  const R = Math.max(g1.tipRadius, g2.tipRadius);
  const box = viewBox([-g1.tipRadius, -R, plane.shaftDistance + g2.tipRadius, R]);
  const { colors, line_width: lw } = viewport;
  // Primitivi di funzionamento a·z/(z1+z2): tangenti anche con spostamento di profilo.
  const a = geometry.centerDistance;
  const zSum = g1.teeth + g2.teeth;
  const shapes: Shape[] = [
    { kind: "circle", c: [0, 0], r: (a * g1.teeth) / zSum, role: "pitch" },
    { kind: "circle", c: c2, r: (a * g2.teeth) / zSum, role: "pitch" },
    { kind: "circle", c: [0, 0], r: driver.diameter / 2, role: "shaft" },
    { kind: "circle", c: c2, r: driven.diameter / 2, role: "shaft" },
  ];

  return (
    <>
      <PlaneSvg box={box} viewport={viewport}>
        {[
          { key: "driver", c: [0, 0] as V2, angle: a1, gear: g1, profile: profiles?.[0] },
          { key: "driven", c: c2, angle: a2 + rest2, gear: g2, profile: profiles?.[1] },
        ].map(({ key, c, angle, gear, profile }) => (
          <g key={key} transform={`translate(${c[0]} ${c[1]}) rotate(${angle})`}>
            {profile ? (
              <polygon
                points={profile.map((p) => p.join(",")).join(" ")}
                fill="none"
                stroke={colors.line}
                strokeWidth={lw}
                vectorEffect="non-scaling-stroke"
                data-gear-teeth={gear.teeth}
              />
            ) : (
              <circle
                r={gear.tipRadius}
                fill="none"
                stroke={colors.line}
                strokeWidth={lw}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {/* Riferimento del dente 0: mostra la rotazione anche a ruote simmetriche. */}
            <line
              x1={0}
              y1={0}
              x2={gear.rootRadius * 0.85}
              y2={0}
              stroke={colors.secondary}
              strokeWidth={lw}
              vectorEffect="non-scaling-stroke"
            />
          </g>
        ))}
        <Shapes shapes={shapes} colors={colors} lineWidth={lw} unit={unitOf(box)} />
      </PlaneSvg>
      <div
        className="flex flex-wrap gap-x-3 border-t border-rule px-3 py-2 text-xs"
        data-testid={`plane-info-${id}`}
      >
        <span className="font-medium text-ink">{id}</span>
        <span className="text-ink-soft">
          z {g1.teeth}/{g2.teeth} · m {fmt(geometry.module, 2)}
        </span>
        <span>interasse {fmt(geometry.centerDistance, 2)} mm</span>
        <span>ε = {fmt(geometry.contactRatio, 2)}</span>
        <span>
          {driver.id} {fmt(mod360(shaftAngle(driver.id)))}° · {driven.id}{" "}
          {fmt(mod360(shaftAngle(driven.id)))}°
        </span>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Pignone-cremagliera
// ---------------------------------------------------------------------------

function RackPlane({
  report,
  id,
  viewport,
}: {
  report: ProjectReport;
  id: string;
  viewport: Settings["viewport"];
}) {
  const data = report.data as Automa;
  const graph = report.graph as NonNullable<ProjectReport["graph"]>;
  const theta = useTimeline((s) => s.thetaDeg);
  const t = data.transmissions.find((x): x is Rack => x.id === id && x.kind === "rack_pinion");
  const geometry = report.transmissions?.rack.get(id);
  const derived = report.derived?.transmissions.find(
    (d): d is RackPinionDerived => d.id === id && d.kind === "rack_pinion",
  );
  const driver = data.shafts.find((s) => s.id === t?.driver_shaft_id);
  const backlash = derived?.backlash_circular ?? 0;
  const shaft = driver ? graph.shafts.get(driver.id) : undefined;
  const period = graph.machinePeriodDeg ?? 360;
  const uCenter =
    t && shaft
      ? rackProfileCenterU(
          t,
          shaft.mode === "continuous"
            ? { mode: "continuous", ratio: toNumber(shaft.ratio) }
            : {
                mode: "oscillating",
                rangeDeg: shaft.rangeDeg,
                angleAtZeroDeg: shaft.angleAtZeroDeg,
              },
          period,
        )
      : 0;
  const totalDisp = derived?.total_travel ?? Math.abs(2 * uCenter);

  const profiles = useMemo(() => {
    if (!geometry) return null;
    try {
      return {
        pinion: spurGearProfile(geometry.pinion, { backlash: backlash / 2 }),
        rack: rackProfile2D(geometry, { backlash: backlash / 2, uCenter }),
      };
    } catch {
      return null;
    }
  }, [geometry, backlash, uCenter]);

  if (!t || !geometry || !driver) {
    return (
      <p className="m-auto text-sm text-ink-soft" data-testid="plane-note">
        Cremagliera non disegnabile: vedi la diagnostica.
      </p>
    );
  }
  const angle = resolveShaftAngleDeg(data, graph, driver.id, theta) ?? 0;
  const deltaAngle = resolveShaftDeltaAngleDeg(data, graph, driver.id, theta) ?? 0;
  const disp = rackDisplacementFromAngle(t, deltaAngle);
  const halfLen = t.rack_length / 2;
  const p = geometry.pinion;
  const vBottom = -geometry.pitchLineDistance - 2.75 * geometry.module;
  const uSpan = Math.max(halfLen + Math.abs(totalDisp) / 2, p.tipRadius * 1.5);
  const usableLength = Math.max(0, t.rack_length - 2 * rackEngagementMargin(geometry));
  const box = viewBox([-uSpan, vBottom, uSpan, p.tipRadius]);
  const { colors, line_width: lw } = viewport;

  const shapes: Shape[] = [
    { kind: "circle", c: [0, 0], r: p.pitchRadius, role: "pitch" },
    { kind: "circle", c: [0, 0], r: driver.diameter / 2, role: "shaft" },
    {
      kind: "line",
      a: [-uSpan, -geometry.pitchLineDistance],
      b: [uSpan, -geometry.pitchLineDistance],
      role: "pitch",
    },
  ];

  return (
    <>
      <PlaneSvg box={box} viewport={viewport}>
        <g transform={`rotate(${angle})`}>
          {profiles ? (
            <polygon
              points={profiles.pinion.map((pt) => pt.join(",")).join(" ")}
              fill="none"
              stroke={colors.line}
              strokeWidth={lw}
              vectorEffect="non-scaling-stroke"
              data-gear-teeth={p.teeth}
            />
          ) : (
            <circle
              r={p.tipRadius}
              fill="none"
              stroke={colors.line}
              strokeWidth={lw}
              vectorEffect="non-scaling-stroke"
            />
          )}
          <line
            x1={0}
            y1={0}
            x2={p.rootRadius * 0.85}
            y2={0}
            stroke={colors.secondary}
            strokeWidth={lw}
            vectorEffect="non-scaling-stroke"
          />
        </g>
        {profiles && (
          <g transform={`translate(${disp} 0)`}>
            <polygon
              points={profiles.rack.map((pt) => pt.join(",")).join(" ")}
              fill="none"
              stroke={colors.line}
              strokeWidth={lw}
              vectorEffect="non-scaling-stroke"
              data-rack-id={id}
            />
          </g>
        )}
        <Shapes shapes={shapes} colors={colors} lineWidth={lw} unit={unitOf(box)} />
      </PlaneSvg>
      <div
        className="flex flex-wrap gap-x-3 border-t border-rule px-3 py-2 text-xs"
        data-testid={`plane-info-${id}`}
      >
        <span className="font-medium text-ink">{id}</span>
        <span className="text-ink-soft">
          z {p.teeth} · m {fmt(geometry.module, 2)}
        </span>
        <span>ε = {fmt(geometry.contactRatio, 2)}</span>
        <span data-testid="rack-disp">corsa s = {fmt(disp, 2)} mm</span>
        {derived?.total_travel !== null && derived?.total_travel !== undefined && (
          <span
            className={derived.total_travel > usableLength + 1e-6 ? "text-alarm" : "text-ink-soft"}
          >
            totale {fmt(derived.total_travel, 1)} / utile {fmt(usableLength, 1)} mm (barra{" "}
            {fmt(t.rack_length, 0)} mm)
          </span>
        )}
        {Math.abs(totalDisp) > 1e-6 && (
          <span className="text-ink-soft">corsa unidirezionale sul periodo</span>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Disegno
// ---------------------------------------------------------------------------

function PlaneSvg({
  box,
  viewport,
  children,
}: {
  box: [number, number, number, number];
  viewport: Settings["viewport"];
  children: ReactNode;
}) {
  const [x, y, w, h] = box;
  return (
    <svg
      className="min-h-0 w-full flex-1"
      viewBox={`${x} ${-(y + h)} ${w} ${h}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ background: viewport.colors.background }}
      role="img"
      aria-label="Vista 2D del piano"
      data-testid="plane-svg"
    >
      <g transform="scale(1 -1)">{children}</g>
    </svg>
  );
}

/** Lato maggiore del riquadro (mm): scala dei simboli di giunti e perni. */
const unitOf = (box: readonly number[]) => Math.max(box[2] ?? 1, box[3] ?? 1);

const ROLE_STYLE: Record<
  Role,
  (c: Colors, lw: number) => { stroke: string; width: number; dash?: string; opacity?: number }
> = {
  link: (c, lw) => ({ stroke: c.line, width: lw * 1.6 }),
  slot: (c, lw) => ({ stroke: c.line, width: lw }),
  ground: (c, lw) => ({ stroke: c.secondary, width: lw, dash: "6 4" }),
  guide: (c, lw) => ({ stroke: c.secondary, width: lw, dash: "2 3" }),
  shaft: (c, lw) => ({ stroke: c.secondary, width: lw }),
  coupler: (c, lw) => ({ stroke: c.highlight, width: lw * 0.75, opacity: 0.6 }),
  trace: (c, lw) => ({ stroke: c.highlight, width: lw, opacity: 0.55 }),
  pitch: (c, lw) => ({ stroke: c.secondary, width: lw * 0.75, dash: "6 3 1 3" }),
  alarm: (c, lw) => ({ stroke: c.alarm, width: lw * 1.6 }),
};

function Shapes({
  shapes,
  colors,
  lineWidth,
  unit,
}: {
  shapes: readonly Shape[];
  colors: Colors;
  lineWidth: number;
  unit: number;
}) {
  return (
    <>
      {shapes.map((shape, i) => (
        <ShapeView
          // biome-ignore lint/suspicious/noArrayIndexKey: le forme si rigenerano a ogni θ nello stesso ordine
          key={i}
          shape={shape}
          colors={colors}
          lineWidth={lineWidth}
          unit={unit}
        />
      ))}
    </>
  );
}

function ShapeView({
  shape,
  colors,
  lineWidth,
  unit,
}: {
  shape: Shape;
  colors: Colors;
  lineWidth: number;
  unit: number;
}) {
  const jointR = unit * 0.009;
  const pivot = unit * 0.022;
  const common = { vectorEffect: "non-scaling-stroke" as const };
  switch (shape.kind) {
    case "line": {
      const st = ROLE_STYLE[shape.role](colors, lineWidth);
      return (
        <line
          {...common}
          x1={shape.a[0]}
          y1={shape.a[1]}
          x2={shape.b[0]}
          y2={shape.b[1]}
          stroke={st.stroke}
          strokeWidth={st.width}
          strokeDasharray={st.dash}
          strokeOpacity={st.opacity}
          strokeLinecap="round"
          data-role={shape.role}
        />
      );
    }
    case "circle": {
      const st = ROLE_STYLE[shape.role](colors, lineWidth);
      return (
        <circle
          {...common}
          cx={shape.c[0]}
          cy={shape.c[1]}
          r={shape.r}
          fill="none"
          stroke={st.stroke}
          strokeWidth={st.width}
          strokeDasharray={st.dash}
          data-role={shape.role}
        />
      );
    }
    case "poly": {
      const st = ROLE_STYLE[shape.role](colors, lineWidth);
      const points = shape.pts.map((p) => p.join(",")).join(" ");
      const props = {
        ...common,
        points,
        stroke: st.stroke,
        strokeWidth: st.width,
        strokeOpacity: st.opacity,
        strokeDasharray: st.dash,
        fill: shape.role === "coupler" ? colors.highlight : "none",
        fillOpacity: shape.role === "coupler" ? 0.08 : undefined,
        "data-role": shape.role,
      };
      return shape.closed ? <polygon {...props} /> : <polyline {...props} />;
    }
    case "joint":
      return (
        <circle
          {...common}
          cx={shape.c[0]}
          cy={shape.c[1]}
          r={jointR}
          fill={colors.background}
          stroke={colors.line}
          strokeWidth={lineWidth}
          data-role="joint"
        />
      );
    case "pivot": {
      const [cx, cy] = shape.c;
      return (
        <g data-role="pivot">
          <polygon
            points={`${cx},${cy} ${cx - pivot * 0.6},${cy - pivot} ${cx + pivot * 0.6},${cy - pivot}`}
            fill="none"
            stroke={colors.line}
            strokeWidth={lineWidth}
            vectorEffect="non-scaling-stroke"
          />
          <line
            x1={cx - pivot}
            y1={cy - pivot}
            x2={cx + pivot}
            y2={cy - pivot}
            stroke={colors.line}
            strokeWidth={lineWidth}
            vectorEffect="non-scaling-stroke"
          />
        </g>
      );
    }
    case "block":
      return (
        <rect
          {...common}
          x={-shape.w / 2}
          y={-shape.h / 2}
          width={shape.w}
          height={shape.h}
          transform={`translate(${shape.c[0]} ${shape.c[1]}) rotate(${shape.angleDeg})`}
          fill={colors.background}
          stroke={colors.line}
          strokeWidth={lineWidth * 1.6}
          data-role="block"
        />
      );
    default:
      return null;
  }
}
