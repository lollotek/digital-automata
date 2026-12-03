/**
 * Stato della timeline: θ dell'albero principale, riproduzione e velocità.
 * Non fa parte del progetto: niente undo, niente salvataggio (D006: ogni posa è una
 * funzione di θ, quindi scrub avanti e indietro sono esatti).
 */
import { create } from "zustand";

export const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/** Giri al minuto usati per la riproduzione quando il drive non è raggiungibile. */
export const FALLBACK_RPM = 10;

interface TimelineState {
  thetaDeg: number;
  playing: boolean;
  speed: Speed;
  /** Porta θ in `[0, period]` (lo scrub può arrivare alla fine del periodo). */
  setTheta: (thetaDeg: number, periodDeg: number) => void;
  /** Avanza (o arretra) di `deltaDeg`, ripartendo dall'inizio dopo la fine del periodo. */
  advance: (deltaDeg: number, periodDeg: number) => void;
  setPlaying: (playing: boolean) => void;
  setSpeed: (speed: Speed) => void;
  reset: () => void;
}

export const clampTheta = (thetaDeg: number, periodDeg: number): number =>
  Number.isFinite(thetaDeg) ? Math.min(periodDeg, Math.max(0, thetaDeg)) : 0;

/** θ riportato in `[0, period)`; da 0 indietro si passa alla fine del periodo. */
export const wrapTheta = (thetaDeg: number, periodDeg: number): number => {
  const t = ((thetaDeg % periodDeg) + periodDeg) % periodDeg;
  return Math.abs(t - periodDeg) < 1e-9 ? 0 : t;
};

/** Avanzamento di θ (gradi al secondo) a velocità 1×: il regime del drive principale. */
export const degreesPerSecond = (rpm: number | null | undefined): number =>
  6 * (rpm && rpm > 0 ? rpm : FALLBACK_RPM);

export const useTimeline = create<TimelineState>()((set) => ({
  thetaDeg: 0,
  playing: false,
  speed: 1,
  setTheta: (thetaDeg, periodDeg) => set({ thetaDeg: clampTheta(thetaDeg, periodDeg) }),
  advance: (deltaDeg, periodDeg) =>
    set((s) => {
      // Alla fine esatta del periodo (dopo uno scrub) il passo indietro resta nel periodo.
      const from = s.thetaDeg >= periodDeg && deltaDeg < 0 ? periodDeg : s.thetaDeg;
      const next = from + deltaDeg;
      return { thetaDeg: next === periodDeg ? next : wrapTheta(next, periodDeg) };
    }),
  setPlaying: (playing) => set({ playing }),
  setSpeed: (speed) => set({ speed }),
  reset: () => set({ thetaDeg: 0, playing: false }),
}));
