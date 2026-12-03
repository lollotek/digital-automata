/**
 * Timeline angolare (spec.md §3.1): θ dell'albero principale su `[0, periodo macchina]`,
 * scrub, riproduzione continua e passo-passo, marcatori dei problemi e tracce dei moti
 * (voluto tratteggiato, ottenuto continuo).
 */
import type { ProjectReport } from "@da/core";
import { cn } from "cn";
import { Pause, Play, SkipBack, StepBack, StepForward } from "lucide-react";
import { useEffect, useMemo } from "react";
import { NumberField } from "@/components/NumberField";
import { Button } from "@/components/ui/button";
import { KIND_LABELS } from "../editor/labels";
import { parsePath } from "../project/paths";
import { useProject } from "../project/store";
import { useSettings } from "../settings/store";
import { type MotionTrack, motionTracks, seriesRange, timelineMarkers } from "./markers";
import { degreesPerSecond, SPEEDS, type Speed, useTimeline } from "./store";
import { usePlayback } from "./usePlayback";

const fmt = (x: number, digits = 1) =>
  x.toLocaleString("it-IT", { maximumFractionDigits: digits, minimumFractionDigits: 0 });

/** Larghezza della colonna delle etichette e rientro del cursore nativo (metà pomello). */
const GRID = "grid grid-cols-[10rem_1fr] items-center gap-x-3";
const TRACK_INSET = "px-2";

export function Timeline({ report }: { report: ProjectReport | null }) {
  const data = report?.data ?? null;
  const period = report?.derived?.machine_period_deg ?? 360;
  const drive = data?.drives.find((d) => d.id === report?.derived?.drive_id);
  const rpm = drive?.rpm ?? null;
  const baseStep = data?.timeline.base_step_deg ?? 2;

  const theta = useTimeline((s) => s.thetaDeg);
  const playing = useTimeline((s) => s.playing);
  const speed = useTimeline((s) => s.speed);
  const { setTheta, advance, setPlaying, setSpeed } = useTimeline.getState();
  usePlayback(period, rpm);

  // Periodo cambiato o progetto chiuso: θ resta nel periodo, la riproduzione si ferma.
  useEffect(() => {
    if (useTimeline.getState().thetaDeg > period) setTheta(0, period);
  }, [period, setTheta]);
  useEffect(() => {
    if (!data) setPlaying(false);
  }, [data, setPlaying]);

  const markers = useMemo(() => timelineMarkers(report, period), [report, period]);
  const tracks = useMemo(() => motionTracks(report), [report]);
  const cursor = `${(theta / period) * 100}%`;
  const seconds = period / (degreesPerSecond(rpm) * speed);

  if (!data) {
    return (
      <div className="flex items-center gap-3 text-xs text-ink-soft">
        <span className="font-medium text-ink">Timeline</span>
        <div className="h-1 flex-1 rounded-full bg-rule" />
        <span>apri un progetto per animarlo</span>
      </div>
    );
  }

  return (
    <div className="grid gap-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">Timeline</span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setTheta(0, period)}
          title="Torna a 0°"
          aria-label="Torna a 0°"
          data-testid="rewind"
        >
          <SkipBack />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => advance(-baseStep, period)}
          title={`Indietro di ${fmt(baseStep)}°`}
          aria-label="Passo indietro"
          data-testid="step-back"
        >
          <StepBack />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          onClick={() => setPlaying(!playing)}
          title={playing ? "Pausa" : "Riproduci"}
          aria-label={playing ? "Pausa" : "Riproduci"}
          aria-pressed={playing}
          data-testid="play"
        >
          {playing ? <Pause /> : <Play />}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => advance(baseStep, period)}
          title={`Avanti di ${fmt(baseStep)}°`}
          aria-label="Passo avanti"
          data-testid="step-forward"
        >
          <StepForward />
        </Button>
        <span className="flex items-center gap-1">
          θ
          <NumberField
            value={Math.round(theta * 100) / 100}
            onCommit={(v) => setTheta(v, period)}
            isValid={(v) => v >= 0 && v <= period}
            className="h-7 w-20 text-xs"
            aria-label="θ (gradi)"
            data-testid="theta-input"
          />
          <span className="text-ink-soft" data-testid="period" data-period={period}>
            / {fmt(period)}°
          </span>
        </span>
        <label className="ml-2 flex items-center gap-1 text-ink-soft">
          velocità
          <select
            className="h-7 rounded-md border border-rule bg-paper px-1 text-xs text-ink"
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value) as Speed)}
            data-testid="speed"
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {fmt(s, 2)}×
              </option>
            ))}
          </select>
        </label>
        <span className="text-ink-soft" title="Regime del drive dell'albero principale">
          {rpm ? `${fmt(rpm)} rpm` : "drive non raggiungibile"} · {fmt(seconds)} s per periodo
        </span>
      </div>

      <div className={GRID}>
        <span className="truncate text-ink-soft">θ albero principale</span>
        <div className={TRACK_INSET}>
          <Markers markers={markers} period={period} />
          <input
            type="range"
            min={0}
            max={period}
            // Scrub continuo (D006: ogni θ è esatto); le frecce avanzano del passo base.
            step="any"
            value={theta}
            onChange={(e) => setTheta(Number(e.target.value), period)}
            onKeyDown={(e) => {
              const dir = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
              if (dir === undefined) return;
              e.preventDefault();
              advance(dir * baseStep, period);
            }}
            className="-mx-2 w-[calc(100%+1rem)] accent-highlight"
            aria-label="θ dell'albero principale"
            aria-valuetext={`${fmt(theta)}°`}
            data-testid="scrubber"
          />
          <Ticks period={period} />
        </div>
      </div>

      {tracks.length > 0 && (
        <div className="grid max-h-36 gap-1 overflow-y-auto" data-testid="motion-tracks">
          {tracks.map((track) => (
            <div key={track.id} className={GRID}>
              <MotionLabel track={track} />
              <div className={cn(TRACK_INSET, "relative h-8")}>
                <div className="relative h-full border-y border-rule/60">
                  <MotionChart track={track} period={period} />
                  <div
                    className="pointer-events-none absolute inset-y-0 w-px bg-highlight"
                    style={{ left: cursor }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Markers({
  markers,
  period,
}: {
  markers: ReturnType<typeof timelineMarkers>;
  period: number;
}) {
  const setTheta = useTimeline((s) => s.setTheta);
  const select = useProject((s) => s.select);
  return (
    <div className="relative h-3" data-testid="markers">
      {markers.map((m) => (
        <button
          key={`${m.path}-${m.code}-${m.thetaDeg}`}
          type="button"
          className={cn(
            "absolute top-0 h-3 w-1.5 -translate-x-1/2 rounded-sm",
            m.severity === "error" ? "bg-alarm" : "bg-amber-500",
          )}
          style={{ left: `${(m.thetaDeg / period) * 100}%` }}
          title={`θ ${fmt(m.thetaDeg)}° — ${m.message}`}
          aria-label={`${m.code} a θ ${fmt(m.thetaDeg)}°`}
          data-testid="marker"
          data-code={m.code}
          data-theta={m.thetaDeg}
          onClick={() => {
            setTheta(m.thetaDeg, period);
            select(parsePath(m.path).slice(0, 2));
          }}
        />
      ))}
    </div>
  );
}

const TICK_STEPS = [
  90,
  180,
  ...[1, 10, 100, 1000].flatMap((p) => [1, 2, 5].map((k) => 360 * k * p)),
];

function Ticks({ period }: { period: number }) {
  // Al più ~9 etichette: 90°, 180° o 1, 2, 5 × 10ⁿ giri.
  const step = TICK_STEPS.find((s) => period / s <= 8) ?? period;
  const ticks = Array.from({ length: Math.floor(period / step) + 1 }, (_, i) => i * step);
  return (
    <div className="relative h-3 text-[10px] text-ink-soft">
      {ticks.map((t) => (
        <span
          key={t}
          className="absolute -translate-x-1/2"
          style={{ left: `${(t / period) * 100}%` }}
        >
          {t}°
        </span>
      ))}
    </div>
  );
}

function MotionLabel({ track }: { track: MotionTrack }) {
  const d = track.derived;
  const unit = d?.unit === "mm" ? " mm" : "°";
  const status =
    d?.status === "ok" && d.max_deviation !== null
      ? `scarto max ${fmt(d.max_deviation, 2)}${unit} a θ ${fmt(d.theta_deg ?? 0)}°`
      : d?.status === "pending"
        ? "membro di una camma o di un'onda: M2"
        : "non valutabile";
  return (
    <div className="min-w-0 leading-tight" data-testid={`motion-label-${track.id}`}>
      <div className="truncate font-medium text-ink">
        {track.id} <span className="font-normal text-ink-soft">{KIND_LABELS[track.kind]}</span>
      </div>
      <div className="truncate text-[10px] text-ink-soft" title={status}>
        {status}
      </div>
    </div>
  );
}

function MotionChart({ track, period }: { track: MotionTrack; period: number }) {
  const colors = useSettings((s) => s.settings.viewport.colors);
  const series = track.series;
  const range = series && seriesRange(series);
  if (!series || !range) {
    return (
      <div className="flex h-full items-center text-[10px] text-ink-soft">
        {series ? "traiettoria: confronto nel piano" : ""}
      </div>
    );
  }
  const [lo, hi] = range;
  const H = 100;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const line = (values: readonly (number | readonly [number, number])[]) =>
    series.thetas.map((t, j) => `${t},${y(values[j] as number)}`).join(" ");
  const worst = track.derived?.theta_deg;
  return (
    <svg
      className="absolute inset-0 h-full w-full overflow-visible"
      viewBox={`0 -4 ${period} ${H + 8}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Moto ${track.id}: voluto e ottenuto`}
      data-testid={`motion-chart-${track.id}`}
    >
      <polyline
        points={line(series.desired)}
        fill="none"
        stroke={colors.secondary}
        strokeWidth={1.25}
        strokeDasharray="4 3"
        vectorEffect="non-scaling-stroke"
        data-series="desired"
      />
      <polyline
        points={line(series.obtained)}
        fill="none"
        stroke={colors.line}
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
        data-series="obtained"
      />
      {worst !== undefined && worst !== null && (
        <line
          x1={worst}
          x2={worst}
          y1={0}
          y2={H}
          stroke={colors.alarm}
          strokeOpacity={0.5}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}
