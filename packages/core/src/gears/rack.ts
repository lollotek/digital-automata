/**
 * Pignone e cremagliera (`rack_pinion`, D004, D008, docs/schema_json.md §2–§3.2).
 *
 * Dentiera di riferimento ISO 53 (addendum `1·m`, dedendum `1,25·m`).
 * Convenzione geometrica v0.6:
 * - la linea primitiva della cremagliera sta sul lato `−(axis × rack_direction)`
 *   a distanza `m·z/2 + profile_shift_pinion·m` dall'asse del pignone;
 * - una rotazione positiva (`ccw`) del pignone trasla la cremagliera lungo
 *   `+rack_direction` con `s(θ) = (m·z/2)·k·θ` (θ in radianti), ancorata a `s(0) = 0`.
 */
import type { Transmission } from "@da/schema";
import type { V2 } from "../mechanisms/plane";
import { involute, pressureAngleAt, rad } from "./involute";
import { ADDENDUM_COEF, DEDENDUM_COEF, minProfileShift, type SpurGearGeometry } from "./spur";

export type RackPinion = Extract<Transmission, { kind: "rack_pinion" }>;

export interface RackPinionInput {
  module: number;
  pressureAngleDeg: number;
  teethPinion: number;
  profileShiftPinion: number;
  rackLength: number;
}

export interface RackPinionGeometry {
  module: number;
  pressureAngleDeg: number;
  pinion: SpurGearGeometry;
  /** Passo circolare / lineare `π·m` (mm). */
  pitch: number;
  /** Distanza tra asse del pignone e linea primitiva della cremagliera `m·z/2 + x·m` (mm). */
  pitchLineDistance: number;
  /** Ricoprimento pignone-cremagliera `ε`. */
  contactRatio: number;
  rackLength: number;
}

const DEG2RAD = Math.PI / 180;
const fmt = (x: number): string => (Math.round(x * 1000) / 1000).toString();

/**
 * Geometria ISO 53 di una trasmissione pignone-cremagliera.
 * Lancia `RangeError` se lo spostamento di profilo rende il pignone invalido
 * (piede ≤ 0, testa ≤ piede, testa dentro il cerchio base, o linea primitiva ≤ 0).
 */
export function rackPinionGeometry(input: RackPinionInput): RackPinionGeometry {
  const { module: m, teethPinion: z, profileShiftPinion: x, rackLength } = input;
  const alpha = rad(input.pressureAngleDeg);
  const r = (m * z) / 2;
  const rb = r * Math.cos(alpha);
  const ra = r + m * (ADDENDUM_COEF + x);
  const rf = r - m * (DEDENDUM_COEF - x);
  const pitchLineDistance = r + x * m;

  const which = `pignone da ${z} denti (spostamento ${x})`;
  if (!(rf > 0)) throw new RangeError(`${which}: raggio di piede ${fmt(rf)} ≤ 0`);
  if (!(ra > rf))
    throw new RangeError(`${which}: testa (${fmt(ra)}) non oltre il piede (${fmt(rf)})`);
  if (!(ra > rb)) {
    throw new RangeError(`${which}: testa (${fmt(ra)}) dentro il cerchio base (${fmt(rb)})`);
  }
  if (!(pitchLineDistance > m * ADDENDUM_COEF)) {
    throw new RangeError(
      `${which}: linea primitiva della cremagliera (${fmt(pitchLineDistance)} mm) troppo vicina all'asse`,
    );
  }

  const s = m * (Math.PI / 2 + 2 * x * Math.tan(alpha));
  const alphaA = pressureAngleAt(rb, ra);
  const sa = 2 * ra * (s / (2 * r) + involute(alpha) - involute(alphaA));
  const xMin = minProfileShift(z, input.pressureAngleDeg);

  const pinion: SpurGearGeometry = {
    teeth: z,
    profileShift: x,
    pitchRadius: r,
    baseRadius: rb,
    tipRadius: ra,
    rootRadius: rf,
    pitchThickness: s,
    tipThickness: sa,
    minProfileShift: xMin,
    undercut: x < xMin - 1e-9,
  };

  // Ricoprimento pignone-cremagliera:
  // tratto di recesso dal punto primitivo alla testa del pignone + tratto di approccio
  // dalla testa della cremagliera (limitato al punto di tangenza al cerchio base).
  const sinA = Math.sin(alpha);
  const recess = Math.sqrt(Math.max(0, ra * ra - rb * rb)) - r * sinA;
  const rawApproach = (m * (ADDENDUM_COEF - x)) / sinA;
  const approach = Math.max(0, Math.min(rawApproach, r * sinA));
  const contactRatio = Math.max(0, (recess + approach) / (Math.PI * m * Math.cos(alpha)));

  return {
    module: m,
    pressureAngleDeg: input.pressureAngleDeg,
    pinion,
    pitch: Math.PI * m,
    pitchLineDistance,
    contactRatio,
    rackLength,
  };
}

/**
 * Traslazione `s` della cremagliera lungo `+rack_direction` (mm) per una variazione angolare
 * `deltaAngleDeg` (gradi) del pignone, ancorata a `s = 0` per `deltaAngleDeg = 0`.
 */
export function rackDisplacementFromAngle(
  t: Pick<RackPinion, "module" | "teeth_pinion">,
  deltaAngleDeg: number,
): number {
  const r = (t.module * t.teeth_pinion) / 2;
  return r * deltaAngleDeg * DEG2RAD;
}

/**
 * Traslazione `s(θ)` della cremagliera lungo `+rack_direction` (mm), ancorata a `s(0) = 0`.
 * `shaftRatio` è il rapporto con segno `k` dell'albero del pignone (rotazione continua).
 */
export function rackDisplacement(
  t: Pick<RackPinion, "module" | "teeth_pinion">,
  shaftRatio: number,
  thetaDeg: number,
): number {
  return rackDisplacementFromAngle(t, shaftRatio * thetaDeg);
}

/** Corsa totale della cremagliera (mm) su un periodo macchina `periodDeg` (rotazione continua). */
export function rackTotalTravel(
  t: Pick<RackPinion, "module" | "teeth_pinion">,
  shaftRatio: number,
  periodDeg: number,
): number {
  return Math.abs(rackDisplacement(t, shaftRatio, periodDeg));
}

/** Corsa totale (mm) su un arco angolare `[minDeg, maxDeg]` (albero oscillante). */
export function rackOscillatingTravel(
  t: Pick<RackPinion, "module" | "teeth_pinion">,
  rangeDeg: readonly [number, number],
): number {
  return Math.abs(rackDisplacementFromAngle(t, rangeDeg[1] - rangeDeg[0]));
}

/**
 * Coordinata `uCenter` (mm) del centro del profilo della cremagliera a `θ = 0` per centrare
 * simmetricamente la corsa effettiva sul periodo macchina (sia per alberi continui sia oscillanti).
 */
export function rackProfileCenterU(
  t: Pick<RackPinion, "module" | "teeth_pinion">,
  shaft:
    | { mode: "continuous"; ratio: number }
    | {
        mode: "oscillating";
        rangeDeg: readonly [number, number] | null;
        angleAtZeroDeg: number | null;
      },
  periodDeg: number,
): number {
  if (shaft.mode === "continuous") {
    return -rackDisplacement(t, shaft.ratio, periodDeg) / 2;
  }
  if (!shaft.rangeDeg || shaft.angleAtZeroDeg === null) return 0;
  const sMin = rackDisplacementFromAngle(t, shaft.rangeDeg[0] - shaft.angleAtZeroDeg);
  const sMax = rackDisplacementFromAngle(t, shaft.rangeDeg[1] - shaft.angleAtZeroDeg);
  return -(sMin + sMax) / 2;
}

/**
 * Margine di ingranamento `c` (mm) a ciascun capo della cremagliera: metà della corda
 * del cerchio di testa del pignone sulla linea di testa della cremagliera più mezzo passo
 * (`c = √(max(0, r_a² − (d − m)²)) + π·m/2`). La corsa utile simmetrica è `rack_length − 2·c`.
 */
export function rackEngagementMargin(geom: RackPinionGeometry): number {
  const ra = geom.pinion.tipRadius;
  const d = geom.pitchLineDistance;
  const m = geom.module;
  const halfChord = Math.sqrt(Math.max(0, ra * ra - (d - m) * (d - m)));
  return halfChord + (Math.PI * m) / 2;
}

export interface RackProfileOptions {
  /** Gioco circolare tolto alla cremagliera (mm): di solito metà del gioco della coppia. */
  backlash?: number;
  /** Altezza del dorso sotto la linea di piede (mm; default `1,5·m`). */
  backingHeight?: number;
  /** Sfasamento lungo `+u` dei denti (mm); default: allineamento esatto al pignone a θ = 0. */
  phaseOffset?: number;
  /**
   * Centro `u₀` della barra lungo `+u` a `θ = 0` (mm; default `0`, tipicamente `−s(P)/2`).
   * Sposta solo gli estremi della barra `[u₀ − L/2, u₀ + L/2]`, mantenendo la fase dei denti
   * ancorata all'ingranamento del pignone a `u = 0` anche per `N·z` dispari.
   */
  uCenter?: number;
}

/**
 * Sfasamento lungo `+u` (mm) dei denti della cremagliera affinché a `θ = 0` i denti
 * ingranino senza sovrapposizioni con `spurGearProfile` (dente 0 su `+u`, cremagliera
 * sul lato `−v` a `−90°`): `{0: +0,5·p, 1: −0,25·p, 2: 0, 3: +0,25·p}` per `z mod 4`.
 */
export function rackMeshPhaseOffset(teethPinion: number, module: number): number {
  const p = Math.PI * module;
  const raw = (((0.5 + (teethPinion % 4) / 4) % 1) + 1) % 1;
  const frac = raw > 0.5 ? raw - 1 : raw;
  return frac * p;
}

/**
 * Profilo 2D chiuso della cremagliera nel piano locale `[u, v]` (D008):
 * - `+u` lungo `+rack_direction`;
 * - `+v` lungo `axis × rack_direction` (quindi la linea primitiva è a `v = −pitchLineDistance`
 *   e i denti puntano verso `+v`, cioè verso il pignone all'origine).
 *
 * Il contorno copre `u ∈ [−rackLength/2, +rackLength/2]` con denti a fianchi diritti
 * inclinati di `pressureAngleDeg` e fase allineata al pignone a `θ = 0`.
 */
export function rackProfile2D(geom: RackPinionGeometry, options: RackProfileOptions = {}): V2[] {
  const { module: m, pitch: p, pitchLineDistance, rackLength } = geom;
  const alpha = rad(geom.pressureAngleDeg);
  const tanA = Math.tan(alpha);
  const backlash = Math.max(0, options.backlash ?? 0);
  const backing = Math.max(0.5 * m, options.backingHeight ?? 1.5 * m);
  const phaseOffset = options.phaseOffset ?? rackMeshPhaseOffset(geom.pinion.teeth, m);
  const uCenter = options.uCenter ?? 0;

  const vPitch = -pitchLineDistance;
  const vTip = vPitch + ADDENDUM_COEF * m;
  const vRoot = vPitch - DEDENDUM_COEF * m;
  const vBack = vRoot - backing;

  // Spessore dente della cremagliera sulla linea primitiva (ridotto del gioco).
  const toothPitch = Math.max(0.1 * m, p / 2 - backlash);
  const halfTip = Math.max(0, toothPitch / 2 - ADDENDUM_COEF * m * tanA);
  const halfRoot = Math.min(p / 2, toothPitch / 2 + DEDENDUM_COEF * m * tanA);

  const uMin = uCenter - rackLength / 2;
  const uMax = uCenter + rackLength / 2;

  // Genera la spezzata superiore (da uMin a uMax) di tutti i denti che intersecano [uMin, uMax].
  const kStart = Math.floor((uMin - phaseOffset - p / 2) / p) - 1;
  const kEnd = Math.ceil((uMax - phaseOffset + p / 2) / p) + 1;
  const top: V2[] = [];

  const pushPoint = (u: number, v: number) => {
    const cu = Math.max(uMin, Math.min(uMax, u));
    const prev = top[top.length - 1];
    if (prev && Math.abs(prev[0] - cu) < 1e-9 && Math.abs(prev[1] - v) < 1e-9) return;
    top.push([cu, v]);
  };

  // Interpola un segmento della dentiera al bordo u = uMin o u = uMax.
  const addSegment = (a: V2, b: V2) => {
    if (b[0] < uMin - 1e-9 || a[0] > uMax + 1e-9) return;
    let p0 = a;
    let p1 = b;
    const dx = b[0] - a[0];
    if (p0[0] < uMin && Math.abs(dx) > 1e-12) {
      const t = (uMin - a[0]) / dx;
      p0 = [uMin, a[1] + t * (b[1] - a[1])];
    }
    if (p1[0] > uMax && Math.abs(dx) > 1e-12) {
      const t = (uMax - a[0]) / dx;
      p1 = [uMax, a[1] + t * (b[1] - a[1])];
    }
    pushPoint(p0[0], p0[1]);
    pushPoint(p1[0], p1[1]);
  };

  for (let k = kStart; k <= kEnd; k++) {
    const center = k * p + phaseOffset;
    const uRootL = center - halfRoot;
    const uTipL = center - halfTip;
    const uTipR = center + halfTip;
    const uRootR = center + halfRoot;
    const uNextRootL = (k + 1) * p + phaseOffset - halfRoot;

    addSegment([uRootL, vRoot], [uTipL, vTip]);
    addSegment([uTipL, vTip], [uTipR, vTip]);
    addSegment([uTipR, vTip], [uRootR, vRoot]);
    addSegment([uRootR, vRoot], [uNextRootL, vRoot]);
  }

  if (top.length === 0) {
    return [
      [uMin, vRoot],
      [uMax, vRoot],
      [uMax, vBack],
      [uMin, vBack],
    ];
  }

  // Chiude il poligono passando dal dorso inferiore (uMax → uMin).
  return [...top, [uMax, vBack], [uMin, vBack]];
}
