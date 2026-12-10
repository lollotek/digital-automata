/**
 * Geometria 2D e cinematica della camma radiale (D008, D005, docs/schema_json.md §2).
 *
 * Tutte le coordinate sono nel piano locale `[u, v]` del meccanismo:
 * - la camma ruota attorno all'origine di `φ = k·θ + phase_offset_deg` (positivo = `ccw`);
 * - un punto fisso sulla camma `p_cam` si trova nel piano del meccanismo a `R(+φ) · p_cam`;
 * - inversamente, il punto della camma a contatto con il cedente all'angolo `ψ` è
 *   `p_cam(ψ) = R(−ψ) · p_world(ψ)`.
 *
 * Supporta tutte le 6 combinazioni `motion` (`translating` / `oscillating`) ×
 * `contact` (`knife` / `roller` / `flat`).
 */
import type { Mechanism } from "@da/schema";
import type { V2 } from "../mechanisms/plane";
import { perp2, unit2 } from "../mechanisms/solvers";
import { type CamLawSample, evaluateCamLaw } from "./laws";

export type RadialCam = Extract<Mechanism, { kind: "radial_cam" }>;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EPS = 1e-9;

/** Ruota un vettore 2D di `rad` radianti (`ccw`). */
export function rotate2(p: V2, rad: number): V2 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}

export interface CamSamplePoint {
  /** Angolo di camma `ψ` (gradi, `[0, 360)`). */
  psiDeg: number;
  law: CamLawSample;
  /** Punto sul profilo reale della camma nel frame fisso alla camma (`φ = 0`). */
  profilePoint: V2;
  /** Punto sulla curva di passo (centro rullo / punta coltello / contatto piatto) nel frame camma. */
  pitchPoint: V2;
  /** Punto di riferimento del cedente nel piano `[u, v]` (centro rullo o contatto). */
  followerPoint: V2;
  /** Punto di contatto effettivo nel piano `[u, v]`. */
  contactPoint: V2;
  /** Versore normale uscente dal profilo della camma nel piano `[u, v]`. */
  normalWorld: V2;
  /** Direzione `u'` del cedente nel piano `[u, v]` (guida o braccio oscillante). */
  followerDirWorld: V2;
  /** Valore scalare del membro `follower` (mm per traslante, gradi di `u'` per oscillante). */
  memberValue: number;
  /** Angolo di pressione (gradi, con segno per traslante, ≥ 0 per oscillante). */
  pressureAngleDeg: number;
  /**
   * Raggio di curvatura con segno della curva di passo (rullo/coltello) o del profilo (piatto).
   * Positivo = convesso (centro di curvatura verso la camma); negativo = concavo; `Infinity` = piatto.
   */
  curvatureRadius: number;
  /** Distanza del punto di contatto dal fulcro lungo il braccio (solo oscillante piatto). */
  flatArmContactDist?: number;
  /** `false` se la geometria del cedente non si chiude o è singolare a questo angolo. */
  valid: boolean;
  /** Eventuale motivo di invalidità geometrica. */
  invalidReason?: "offset_exceeds_base" | "follower_not_closing" | "flat_cusp";
}

export interface CamFollowerPose {
  /** Valore scalare del membro `follower` (mm per traslante, gradi per oscillante). */
  value: number;
  /** Posizione di riferimento del cedente nel piano `[u, v]` (centro rullo o contatto). */
  origin: V2;
  /** Direzione `u'` del cedente nel piano `[u, v]`. */
  dir: V2;
  /** Punto di contatto sul profilo della camma nel piano `[u, v]`. */
  contact: V2;
  /** Fulcro nel piano `[u, v]` (solo cedente oscillante). */
  pivot?: V2;
  /** Angolo di pressione a questa posa (gradi). */
  pressureAngleDeg: number;
  /** Alzata corrente (mm per traslante, gradi per oscillante). */
  lift: number;
  /** Fase attiva. */
  phaseIndex: number;
  phaseLaw: CamLawSample["phase"]["law"];
  valid: boolean;
}

/** Valuta cinematica, contatto, angolo di pressione e curvatura a un angolo `psiDeg`. */
export function evaluateCamAt(cam: RadialCam, psiDeg: number): CamSamplePoint {
  const law = evaluateCamLaw(cam.phases, psiDeg);
  const f = cam.follower;
  if (f.motion === "translating") {
    return evalTranslating(cam, f, psiDeg, law);
  }
  return evalOscillating(cam, f, psiDeg, law);
}

/** Posa del cedente (e valore del membro `follower`) all'angolo di camma `phiDeg`. */
export function solveRadialCam(cam: RadialCam, phiDeg: number): CamFollowerPose {
  const s = evaluateCamAt(cam, phiDeg);
  return {
    value: s.memberValue,
    origin: s.followerPoint,
    dir: s.followerDirWorld,
    contact: s.contactPoint,
    ...(cam.follower.motion === "oscillating" ? { pivot: cam.follower.pivot } : {}),
    pressureAngleDeg: s.pressureAngleDeg,
    lift: s.law.lift,
    phaseIndex: s.law.phaseIndex,
    phaseLaw: s.law.phase.law,
    valid: s.valid,
  };
}

/**
 * Genera il profilo 2D chiuso della camma (nel frame solidale alla camma a `φ = 0`),
 * pronto per viste 2D/3D ed export (D008).
 *
 * `samplesPerRev` è il numero di punti sull'intero giro (default 360).
 *
 * Sui raccordi con discontinuità di velocità (es. fase `snap` con cedente a rullo):
 * - sugli spigoli concavi (normale che ruota in senso orario nel frame camma) inserisce
 *   l'arco di raggio `roller_radius` centrato sul centro del rullo;
 * - sugli spigoli convessi (dove l'offset del rullo si auto-interseca creando un ricciolo
 *   triangolare) taglia il cappio all'intersezione esatta tra i due fianchi.
 */
export function camProfile2D(
  cam: RadialCam,
  samplesPerRev = 360,
): { profile: V2[]; pitch: V2[]; valid: boolean } {
  const n = Math.max(36, Math.round(samplesPerRev));
  const rawProfile: V2[] = [];
  const pitch: V2[] = [];
  const normalsCam: V2[] = [];
  let valid = true;
  for (let i = 0; i < n; i++) {
    const psi = (360 * i) / n;
    const s = evaluateCamAt(cam, psi);
    if (!s.valid) valid = false;
    rawProfile.push(s.profilePoint);
    pitch.push(s.pitchPoint);
    normalsCam.push(rotate2(s.normalWorld, -psi * DEG2RAD));
  }

  const rr = cam.follower.contact === "roller" ? (cam.follower.roller_radius ?? 0) : 0;
  let profile = rawProfile;
  if (rr > EPS) {
    profile = insertConcaveRollerFillets(cam, rawProfile, normalsCam, n, rr);
  }
  profile = trimSelfIntersectingLoops(profile);
  return { profile, pitch, valid };
}

/**
 * Inserisce archi di raggio `rr` sugli spigoli concavi (discontinuità di normale con
 * rotazione oraria nel frame camma, tipicamente `snap → dwell`).
 */
function insertConcaveRollerFillets(
  cam: RadialCam,
  profile: V2[],
  normalsCam: V2[],
  n: number,
  rr: number,
): V2[] {
  const stepDeg = 360 / n;
  const out: V2[] = [];
  const MIN_JUMP_RAD = 5 * DEG2RAD;
  const ARC_STEP_RAD = 6 * DEG2RAD;

  for (let i = 0; i < n; i++) {
    const pCurr = profile[i] as V2;
    out.push(pCurr);

    const j = (i + 1) % n;
    // Controlla solo gli intervalli che attraversano un confine di fase con discontinuità di velocità
    // (es. `snap → dwell`): dentro una fase liscia (`cycloidal`, `drop`, …) la normale ruota con continuità.
    const psiStart = i * stepDeg;
    const psiEnd = psiStart + stepDeg;
    const boundary = cam.phases.find(
      (ph) => ph.from_deg > psiStart + EPS && ph.from_deg <= psiEnd + EPS,
    );
    if (!boundary) continue;

    const beforeB = evaluateCamAt(cam, boundary.from_deg - 1e-4);
    const afterB = evaluateCamAt(cam, boundary.from_deg + 1e-4);
    if (Math.abs(beforeB.law.velocity - afterB.law.velocity) <= 1e-3) continue;

    const n1 = normalsCam[i] as V2;
    const n2 = normalsCam[j] as V2;
    // Nel frame camma il profilo procede in senso orario: uno spigolo concavo ruota la normale
    // in senso orario (`cross(n1, n2) < 0`).
    const crossN = n1[0] * n2[1] - n1[1] * n2[0];
    const dotN = Math.max(-1, Math.min(1, n1[0] * n2[0] + n1[1] * n2[1]));
    const angle = Math.acos(dotN);
    if (crossN < 0 && angle > MIN_JUMP_RAD) {
      const center = evaluateCamAt(cam, boundary.from_deg).pitchPoint;
      const a1 = Math.atan2(n1[1], n1[0]);
      const segs = Math.max(2, Math.ceil(angle / ARC_STEP_RAD));
      for (let k = 1; k < segs; k++) {
        const a = a1 - (angle * k) / segs;
        out.push([center[0] - rr * Math.cos(a), center[1] - rr * Math.sin(a)]);
      }
    }
  }
  return out;
}

/** Area con segno di un poligono chiuso (Formula di Gauss / shoelace). */
function signedPolygonArea(pts: readonly V2[]): number {
  let area = 0;
  const m = pts.length;
  for (let i = 0; i < m; i++) {
    const a = pts[i] as V2;
    const b = pts[(i + 1) % m] as V2;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area;
}

/** Intersezione stretta tra i segmenti a1-a2 e b1-b2 (esclusi gli estremi). */
function segmentIntersection(a1: V2, a2: V2, b1: V2, b2: V2): V2 | null {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= 1e-12) return null;
  const rx = b1[0] - a1[0];
  const ry = b1[1] - a1[1];
  const t = (rx * dby - ry * dbx) / denom;
  const u = (rx * day - ry * dax) / denom;
  if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
    return [a1[0] + t * dax, a1[1] + t * day];
  }
  return null;
}

/**
 * Rimuove eventuali cappi auto-intersecanti (es. ricciolo triangolare sugli spigoli
 * convessi di una camma `snap` a rullo), conservando il ramo di area maggiore.
 */
function trimSelfIntersectingLoops(input: V2[]): V2[] {
  let pts = input;
  const MAX_PASSES = 32;

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const m = pts.length;
    if (m < 4) break;

    let hit: { i: number; j: number; x: V2 } | null = null;
    for (let i = 0; i < m && !hit; i++) {
      const a1 = pts[i] as V2;
      const a2 = pts[(i + 1) % m] as V2;
      for (let j = i + 2; j < m; j++) {
        if (i === 0 && j === m - 1) continue; // segmenti adiacenti sul ciclo chiuso
        const b1 = pts[j] as V2;
        const b2 = pts[(j + 1) % m] as V2;
        const x = segmentIntersection(a1, a2, b1, b2);
        if (x) {
          hit = { i, j, x };
          break;
        }
      }
    }

    if (!hit) break;
    const { i, j, x } = hit;
    const loopA: V2[] = [x, ...pts.slice(i + 1, j + 1)];
    const loopB: V2[] = [...pts.slice(0, i + 1), x, ...pts.slice(j + 1)];
    pts = Math.abs(signedPolygonArea(loopA)) >= Math.abs(signedPolygonArea(loopB)) ? loopA : loopB;
  }

  return pts;
}

// ---------------------------------------------------------------------------
// Cedente traslante (knife / roller / flat)
// ---------------------------------------------------------------------------

function evalTranslating(
  cam: RadialCam,
  f: Extract<RadialCam["follower"], { motion: "translating" }>,
  psiDeg: number,
  law: CamLawSample,
): CamSamplePoint {
  const d = unit2(f.direction);
  // Convenzione v0.6: offset > 0 sposta la guida a −90° (a destra) rispetto a direction.
  const r: V2 = [d[1], -d[0]];
  const e = f.offset ?? 0;
  const psiRad = psiDeg * DEG2RAD;
  const { lift: s, velocity: sp, acceleration: spp } = law;

  if (f.contact === "flat") {
    const y = cam.base_radius + s;
    // Punto di contatto nel piano [u, v]: (Rb + s)·d + s'·r
    const contactWorld: V2 = [y * d[0] + sp * r[0], y * d[1] + sp * r[1]];
    // Punto di riferimento del cedente sull'asse della guida (a offset e)
    const followerWorld: V2 = [y * d[0] + e * r[0], y * d[1] + e * r[1]];
    const pCam = rotate2(contactWorld, -psiRad);
    const rho = y + spp;
    return {
      psiDeg,
      law,
      profilePoint: pCam,
      pitchPoint: pCam,
      followerPoint: followerWorld,
      contactPoint: contactWorld,
      normalWorld: d,
      followerDirWorld: d,
      memberValue: s,
      pressureAngleDeg: 0,
      curvatureRadius: rho,
      valid: rho > EPS,
      ...(rho <= EPS ? { invalidReason: "flat_cusp" as const } : {}),
    };
  }

  const rr = f.contact === "roller" ? (f.roller_radius ?? 0) : 0;
  const rp = cam.base_radius + rr;
  if (Math.abs(e) >= rp - EPS) {
    const fallback: V2 = [rp * d[0], rp * d[1]];
    const pCam = rotate2(fallback, -psiRad);
    return {
      psiDeg,
      law,
      profilePoint: pCam,
      pitchPoint: pCam,
      followerPoint: fallback,
      contactPoint: fallback,
      normalWorld: d,
      followerDirWorld: d,
      memberValue: s,
      pressureAngleDeg: 90,
      curvatureRadius: 0,
      valid: false,
      invalidReason: "offset_exceeds_base",
    };
  }

  const s0 = Math.sqrt(rp * rp - e * e);
  const y = s0 + s;
  const cWorld: V2 = [y * d[0] + e * r[0], y * d[1] + e * r[1]];
  // Tangente curva di passo nel frame camma (riportata in world): (s' − e)·d + (s0 + s)·r
  const td = sp - e;
  const tr = y;
  const tNorm = Math.hypot(td, tr);
  // Normale uscente: J·t = (s0 + s)·d − (s' − e)·r
  const nWorld: V2 =
    tNorm > EPS ? [(y * d[0] - td * r[0]) / tNorm, (y * d[1] - td * r[1]) / tNorm] : d;
  const contactWorld: V2 = [cWorld[0] - rr * nWorld[0], cWorld[1] - rr * nWorld[1]];
  const pitchCam = rotate2(cWorld, -psiRad);
  const profileCam = rotate2(contactWorld, -psiRad);

  const alphaDeg = Math.atan2(td, y) * RAD2DEG;
  // Curvatura curva di passo: κ = ((s0+s)(s0+s−s'') + (s'−e)(2s'−e)) / ‖t‖³
  const num = y * (y - spp) + td * (2 * sp - e);
  const kappa = tNorm > EPS ? num / (tNorm * tNorm * tNorm) : 0;
  const rho = Math.abs(kappa) > EPS ? 1 / kappa : Number.POSITIVE_INFINITY;

  return {
    psiDeg,
    law,
    profilePoint: profileCam,
    pitchPoint: pitchCam,
    followerPoint: cWorld,
    contactPoint: contactWorld,
    normalWorld: nWorld,
    followerDirWorld: d,
    memberValue: s,
    pressureAngleDeg: alphaDeg,
    curvatureRadius: rho,
    valid: tNorm > EPS,
  };
}

// ---------------------------------------------------------------------------
// Cedente oscillante (knife / roller / flat)
// ---------------------------------------------------------------------------

function evalOscillating(
  cam: RadialCam,
  f: Extract<RadialCam["follower"], { motion: "oscillating" }>,
  psiDeg: number,
  law: CamLawSample,
): CamSamplePoint {
  const P = f.pivot;
  const d = Math.hypot(P[0], P[1]);
  const L = f.arm_length;
  const sigma = f.assembly_branch === "open" ? 1 : -1;
  const psiRad = psiDeg * DEG2RAD;

  // Lift, velocity, acceleration per oscillante sono in gradi → convertiamo in radianti.
  const beta = law.lift * DEG2RAD;
  const bp = law.velocity * DEG2RAD;
  const bpp = law.acceleration * DEG2RAD;

  const ep: V2 = d > EPS ? [P[0] / d, P[1] / d] : [1, 0];
  const ePerp: V2 = perp2(ep); // +90° da O → P

  const makeInvalid = (reason: "follower_not_closing" | "flat_cusp"): CamSamplePoint => ({
    psiDeg,
    law,
    profilePoint: [cam.base_radius, 0],
    pitchPoint: [cam.base_radius, 0],
    followerPoint: P,
    contactPoint: P,
    normalWorld: ep,
    followerDirWorld: ep,
    memberValue: 0,
    pressureAngleDeg: 90,
    curvatureRadius: 0,
    valid: false,
    invalidReason: reason,
  });

  if (f.contact === "flat") {
    if (d <= cam.base_radius + EPS) return makeInvalid("follower_not_closing");
    const gamma0 = Math.asin(cam.base_radius / d);
    const gamma = gamma0 + beta;
    if (gamma <= EPS || gamma >= Math.PI / 2 - EPS) return makeInvalid("follower_not_closing");

    const cg = Math.cos(gamma);
    const sg = Math.sin(gamma);
    const aDir: V2 = [-cg * ep[0] + sigma * sg * ePerp[0], -cg * ep[1] + sigma * sg * ePerp[1]];
    const aPerp: V2 = [sg * ep[0] + sigma * cg * ePerp[0], sg * ep[1] + sigma * cg * ePerp[1]];
    const memberAngleDeg = Math.atan2(aDir[1], aDir[0]) * RAD2DEG;

    const denom = sigma + bp;
    if (denom * sigma <= EPS) return makeInvalid("flat_cusp");
    const q = (sigma * d * cg) / denom;
    const contactWorld: V2 = [P[0] + q * aDir[0], P[1] + q * aDir[1]];
    const pCam = rotate2(contactWorld, -psiRad);

    // Derivata prima e seconda nel frame camma per raggio di curvatura del profilo piatto:
    // dq/dψ = σ·d·(−sin(γ)·β'·(σ+β') − cos(γ)·β'') / (σ+β')²
    const qp = (sigma * d * (-sg * bp * denom - cg * bpp)) / (denom * denom);
    // p' = q'·aDir + q·β'·aPerp;  J·p = J·P + q·J·aDir = d·ePerp − σ·q·aPerp
    // Poiché p_world·aPerp = d·sinγ, la tangente t = p' − J·p è parallela ad aDir!
    // Verifica: t·aDir = q' − (J·P)·aDir = q' − d·(ePerp·aDir) = q' − σ·d·sinγ
    const tAlongA = qp - sigma * d * sg;
    // La normale al profilo piatto è aPerp; ruota nel frame camma alla velocità angolare
    // d(arg(R(-ψ)aPerp))/dψ = −(σ·β' + 1) = −σ·(σ + β') → |ω_n| = |σ + β'|
    // Per convessità (curvatura positiva verso l'interno camma):
    // con σ = +1, t = tAlongA·aDir e d(aPerp)/dψ_cam = −(1+β')·aDir → ρ = −tAlongA / (1+β')
    // con σ = −1, tAlongA ha segno opposto → ρ = −σ·tAlongA / (σ·denom) = −tAlongA / denom
    const rho = -tAlongA / denom;

    return {
      psiDeg,
      law,
      profilePoint: pCam,
      pitchPoint: pCam,
      followerPoint: contactWorld,
      contactPoint: contactWorld,
      normalWorld: aPerp,
      followerDirWorld: aDir,
      memberValue: memberAngleDeg,
      pressureAngleDeg: 0,
      curvatureRadius: rho,
      flatArmContactDist: q,
      valid: rho > EPS,
      ...(rho <= EPS ? { invalidReason: "flat_cusp" as const } : {}),
    };
  }

  // Cedente oscillante a coltello o a rullo
  const rr = f.contact === "roller" ? (f.roller_radius ?? 0) : 0;
  const rp = cam.base_radius + rr;
  if (d <= EPS || rp <= Math.abs(d - L) + EPS || rp >= d + L - EPS) {
    return makeInvalid("follower_not_closing");
  }
  const cosG0 = (d * d + L * L - rp * rp) / (2 * d * L);
  if (cosG0 < -1 + EPS || cosG0 > 1 - EPS) return makeInvalid("follower_not_closing");
  const gamma0 = Math.acos(cosG0);
  const gamma = gamma0 + beta;
  if (gamma <= EPS || gamma >= Math.PI - EPS) return makeInvalid("follower_not_closing");

  const cg = Math.cos(gamma);
  const sg = Math.sin(gamma);
  const aDir: V2 = [-cg * ep[0] + sigma * sg * ePerp[0], -cg * ep[1] + sigma * sg * ePerp[1]];
  const aPerp: V2 = [sg * ep[0] + sigma * cg * ePerp[0], sg * ep[1] + sigma * cg * ePerp[1]];
  const memberAngleDeg = Math.atan2(aDir[1], aDir[0]) * RAD2DEG;

  const cWorld: V2 = [P[0] + L * aDir[0], P[1] + L * aDir[1]];
  const cpWorld: V2 = [L * bp * aPerp[0], L * bp * aPerp[1]];
  const cppWorld: V2 = [
    L * bpp * aPerp[0] - L * bp * bp * aDir[0],
    L * bpp * aPerp[1] - L * bp * bp * aDir[1],
  ];

  // Tangente curva di passo in world: t = c' − J·c
  const Jc = perp2(cWorld);
  const t: V2 = [cpWorld[0] - Jc[0], cpWorld[1] - Jc[1]];
  const tNorm = Math.hypot(t[0], t[1]);
  if (tNorm <= EPS) return makeInvalid("follower_not_closing");

  // Normale uscente: n = J·t
  const n: V2 = perp2(t);
  const nWorld: V2 = [n[0] / tNorm, n[1] / tNorm];
  const contactWorld: V2 = [cWorld[0] - rr * nWorld[0], cWorld[1] - rr * nWorld[1]];
  const pitchCam = rotate2(cWorld, -psiRad);
  const profileCam = rotate2(contactWorld, -psiRad);

  // Angolo di pressione: angolo tra la normale nWorld e la direzione di moto del rullo aPerp
  const cosAlpha = Math.min(1, Math.max(-1, Math.abs(nWorld[0] * aPerp[0] + nWorld[1] * aPerp[1])));
  const alphaDeg = Math.acos(cosAlpha) * RAD2DEG;

  // Curvatura: a_curve = c'' − 2·J·c' − c
  const Jcp = perp2(cpWorld);
  const aCurve: V2 = [cppWorld[0] - 2 * Jcp[0] - cWorld[0], cppWorld[1] - 2 * Jcp[1] - cWorld[1]];
  const kappa = -(aCurve[0] * n[0] + aCurve[1] * n[1]) / (tNorm * tNorm * tNorm);
  const rho = Math.abs(kappa) > EPS ? 1 / kappa : Number.POSITIVE_INFINITY;

  return {
    psiDeg,
    law,
    profilePoint: profileCam,
    pitchPoint: pitchCam,
    followerPoint: cWorld,
    contactPoint: contactWorld,
    normalWorld: nWorld,
    followerDirWorld: aDir,
    memberValue: memberAngleDeg,
    pressureAngleDeg: alphaDeg,
    curvatureRadius: rho,
    valid: true,
  };
}

export interface CamPositiveTrack2D {
  /** Contorno interno del canale (lato verso il centro della camma, orientamento antiorario). */
  innerTrack: V2[];
  /** Contorno esterno del canale (lato verso il bordo della camma, orientamento antiorario). */
  outerTrack: V2[];
  /** Disco esterno di contenimento della camma a canale (orientamento antiorario). */
  outerDisk: V2[];
  /** Semilarghezza effettiva del canale (raggio rullo + gioco radiale per lato). */
  halfTrackWidthMm: number;
}

function ensureCcw(pts: V2[]): V2[] {
  return signedPolygonArea(pts) < 0 ? [...pts].reverse() : pts;
}

/**
 * Doppio contorno a canale per camme desmodromiche (`return: "positive"`, D008, M5):
 * genera il contorno interno del canale, il contorno esterno del canale e il disco
 * esterno di contenimento a partire dalla curva di passo del cedente a rullo.
 * `clearanceMm` è il gioco radiale per lato (`sliding_clearance_radial`), coerente
 * con i fori calibrati: la larghezza totale del canale è `2·(r_rullo + clearanceMm)`.
 * Lancia `RangeError` se il cedente non ha contatto `"roller"`.
 */
export function camPositiveTrack2D(
  cam: RadialCam,
  options: { clearanceMm?: number; wallThicknessMm?: number; samples?: number } = {},
): CamPositiveTrack2D {
  if (cam.follower.contact !== "roller" || cam.follower.roller_radius === undefined) {
    throw new RangeError(
      `camma "${cam.id}": il doppio contorno a canale (return: "positive") richiede un cedente con contatto "roller"`,
    );
  }
  const n = Math.max(36, options.samples ?? 180);
  const clearance = Math.max(0, options.clearanceMm ?? 0.15);
  const wall = Math.max(2, options.wallThicknessMm ?? 4);
  const halfTrack = cam.follower.roller_radius + clearance;

  const innerRaw: V2[] = [];
  const outerRaw: V2[] = [];
  const diskRaw: V2[] = [];

  for (let i = 0; i < n; i++) {
    const psiDeg = (i * 360) / n;
    const s = evaluateCamAt(cam, psiDeg);
    if (!s.valid) continue;
    const nCam = rotate2(s.normalWorld, -psiDeg * DEG2RAD);
    const p = s.pitchPoint;
    innerRaw.push([p[0] - halfTrack * nCam[0], p[1] - halfTrack * nCam[1]]);
    outerRaw.push([p[0] + halfTrack * nCam[0], p[1] + halfTrack * nCam[1]]);
    diskRaw.push([p[0] + (halfTrack + wall) * nCam[0], p[1] + (halfTrack + wall) * nCam[1]]);
  }

  return {
    innerTrack: ensureCcw(trimSelfIntersectingLoops(innerRaw)),
    outerTrack: ensureCcw(trimSelfIntersectingLoops(outerRaw)),
    outerDisk: ensureCcw(trimSelfIntersectingLoops(diskRaw)),
    halfTrackWidthMm: halfTrack,
  };
}
