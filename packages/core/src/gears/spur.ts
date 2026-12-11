/**
 * Ruote cilindriche a denti diritti esterni con spostamento di profilo (D004, spec.md §3.3).
 *
 * Dentiera di riferimento ISO 53: addendum `1·m`, dedendum `1,25·m`. Nessun
 * raccordo trocoidale al piede: il fianco scende radiale dal cerchio base al
 * cerchio di piede (sufficiente per la stampa; da rifinire in M5 se serve).
 *
 * Unità: mm e radianti nei calcoli; gradi solo nei valori esposti (`…Deg`).
 */
import { deg, involute, involuteInverse, pressureAngleAt, rad } from "./involute";

/** Coefficiente di addendum della dentiera di riferimento. */
export const ADDENDUM_COEF = 1;
/** Coefficiente di dedendum (addendum + gioco di testa 0,25). */
export const DEDENDUM_COEF = 1.25;
/** Ricoprimento consigliato: sotto si ha un avviso (docs/schema_json.md §5.3). */
export const MIN_CONTACT_RATIO = 1.2;
/** Ricoprimento minimo: sotto l'ingranamento è discontinuo (errore). */
export const MIN_CONTACT_RATIO_ERROR = 1;
/** Spessore minimo consigliato in testa al dente, in moduli. */
export const MIN_TIP_THICKNESS_MODULE = 0.25;

export interface SpurPairInput {
  module: number;
  pressureAngleDeg: number;
  teeth: readonly [number, number];
  profileShift: readonly [number, number];
}

export interface SpurGearGeometry {
  teeth: number;
  profileShift: number;
  pitchRadius: number;
  baseRadius: number;
  tipRadius: number;
  rootRadius: number;
  /** Spessore circolare sul primitivo, senza gioco (mm). */
  pitchThickness: number;
  /** Spessore circolare in testa (mm); ≤ 0 se il dente si appuntisce. */
  tipThickness: number;
  /** Spostamento minimo per evitare il sottotaglio. */
  minProfileShift: number;
  undercut: boolean;
}

export interface SpurPairGeometry {
  module: number;
  pressureAngleDeg: number;
  gears: readonly [SpurGearGeometry, SpurGearGeometry];
  /** Interasse di riferimento senza spostamenti `m·(z1+z2)/2`. */
  referenceCenterDistance: number;
  /** Interasse di funzionamento (senza gioco). */
  centerDistance: number;
  workingPressureAngleDeg: number;
  /** Accorciamento delle teste `k·m` per conservare il gioco al piede (mm). */
  tipShortening: number;
  contactRatio: number;
}

/** Spostamento minimo senza sottotaglio: `x_min = ha* − z·sin²α / 2`. */
export function minProfileShift(teeth: number, pressureAngleDeg: number): number {
  const s = Math.sin(rad(pressureAngleDeg));
  return ADDENDUM_COEF - (teeth * s * s) / 2;
}

/** Somma degli spostamenti a cui `inv αw` si annulla: sotto non c'è ingranamento. */
export function minShiftSum(teethSum: number, pressureAngleDeg: number): number {
  const alpha = rad(pressureAngleDeg);
  return (-involute(alpha) * teethSum) / (2 * Math.tan(alpha));
}

/**
 * Geometria di una coppia esterna.
 *
 * - `inv αw = inv α + 2·tan α·(x1+x2)/(z1+z2)`;
 * - `a = a0·cos α / cos αw`, con `a0 = m·(z1+z2)/2`;
 * - accorciamento delle teste `k = (x1+x2) − (a − a0)/m` (solo se positivo);
 * - ricoprimento `ε = (√(ra1²−rb1²) + √(ra2²−rb2²) − a·sin αw) / (π·m·cos α)`.
 *
 * Lancia `RangeError` se la coppia non può esistere: somma degli spostamenti così
 * negativa che `inv αw ≤ 0` (vedi `minShiftSum`), oppure uno spostamento così
 * estremo che una ruota ha raggio di piede ≤ 0, testa sotto il piede o nessun
 * tratto a evolvente (testa dentro il cerchio base).
 */
export function spurPairGeometry(input: SpurPairInput): SpurPairGeometry {
  const { module: m, teeth, profileShift } = input;
  const alpha = rad(input.pressureAngleDeg);
  const [z1, z2] = teeth;
  const [x1, x2] = profileShift;
  const a0 = (m * (z1 + z2)) / 2;
  const invAw = involute(alpha) + (2 * Math.tan(alpha) * (x1 + x2)) / (z1 + z2);
  if (!(invAw > 0)) {
    throw new RangeError(
      `somma degli spostamenti ${x1 + x2} sotto il minimo ${minShiftSum(z1 + z2, input.pressureAngleDeg)}`,
    );
  }
  const alphaW = involuteInverse(invAw);
  const a = (a0 * Math.cos(alpha)) / Math.cos(alphaW);
  const k = Math.max(0, x1 + x2 - (a - a0) / m);

  const gear = (z: number, x: number): SpurGearGeometry => {
    const r = (m * z) / 2;
    const rb = r * Math.cos(alpha);
    const ra = r + m * (ADDENDUM_COEF + x - k);
    const rf = r - m * (DEDENDUM_COEF - x);
    const which = `ruota da ${z} denti (spostamento ${x})`;
    if (!(rf > 0)) throw new RangeError(`${which}: raggio di piede ${fmt(rf)} ≤ 0`);
    if (!(ra > rf))
      throw new RangeError(`${which}: testa (${fmt(ra)}) non oltre il piede (${fmt(rf)})`);
    if (!(ra > rb)) {
      throw new RangeError(`${which}: testa (${fmt(ra)}) dentro il cerchio base (${fmt(rb)})`);
    }
    const s = m * (Math.PI / 2 + 2 * x * Math.tan(alpha));
    const alphaA = pressureAngleAt(rb, ra);
    const sa = 2 * ra * (s / (2 * r) + involute(alpha) - involute(alphaA));
    const xMin = minProfileShift(z, input.pressureAngleDeg);
    return {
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
  };
  const g1 = gear(z1, x1);
  const g2 = gear(z2, x2);
  const approach = (g: SpurGearGeometry) =>
    Math.sqrt(Math.max(0, g.tipRadius ** 2 - g.baseRadius ** 2));
  const contactRatio =
    (approach(g1) + approach(g2) - a * Math.sin(alphaW)) / (Math.PI * m * Math.cos(alpha));

  return {
    module: m,
    pressureAngleDeg: input.pressureAngleDeg,
    gears: [g1, g2],
    referenceCenterDistance: a0,
    centerDistance: a,
    workingPressureAngleDeg: deg(alphaW),
    tipShortening: k * m,
    contactRatio,
  };
}

const fmt = (x: number): string => (Math.round(x * 1000) / 1000).toString();

// ---------------------------------------------------------------------------
// Profilo del dente (D008: unica fonte della geometria 2D)
// ---------------------------------------------------------------------------

export interface ProfileOptions {
  /** Gioco circolare tolto a questa ruota sul primitivo (mm): di solito metà del gioco della coppia. */
  backlash?: number;
  /** Punti per fianco a evolvente. */
  flankPoints?: number;
  /** Punti per arco di testa e di piede. */
  arcPoints?: number;
}

/** Semi-angolo del dente al piede (radianti) tenuto conto del gioco sottratto a questa ruota. */
export function spurRootHalfAngle(gear: SpurGearGeometry, backlash = 0): number {
  const { pitchRadius: r, baseRadius: rb, rootRadius: rf } = gear;
  const invAlpha = involute(Math.acos(rb / r));
  const halfPitchAngle = (gear.pitchThickness - backlash) / (2 * r);
  const flankStart = Math.max(rb, rf);
  return halfPitchAngle + invAlpha - involute(pressureAngleAt(rb, flankStart));
}

/** Verifica che il gioco applicato a questa ruota lasci un profilo del dente valido al piede. */
export function isSpurBacklashValid(gear: SpurGearGeometry, backlash: number): boolean {
  if (!Number.isFinite(backlash) || backlash < 0) return false;
  const rootHalf = spurRootHalfAngle(gear, backlash);
  return rootHalf > 0 && rootHalf < Math.PI / gear.teeth;
}

/** Semi-dente di una ruota a evolvente, in coordinate polari relative all'asse del dente. */
export interface SpurToothHalf {
  /** Raggi del fianco dal piede alla testa, con il semi-angolo del dente a ciascun raggio. */
  flank: readonly { radius: number; halfAngle: number }[];
  /** Il dente si appuntisce prima del cerchio di testa: l'ultimo punto del fianco è il vertice. */
  pointed: boolean;
  /** Semi-angolo del dente in testa (0 se appuntito). */
  tipHalf: number;
  /** Semi-angolo del dente al piede (inizio del fianco). */
  rootHalf: number;
}

/**
 * Fianco a evolvente di un dente (gioco compreso), campionato dal piede alla testa.
 * Vale anche per ruote virtuali con numero di denti non intero (Tredgold, conici).
 * Lancia `RangeError` se il dente è più largo del passo al piede o si appuntisce
 * già sul cerchio base.
 */
export function spurToothHalf(
  gear: SpurGearGeometry,
  backlash: number,
  flankPoints: number,
): SpurToothHalf {
  const { teeth: z, pitchRadius: r, baseRadius: rb, tipRadius: ra, rootRadius: rf } = gear;
  const invAlpha = involute(Math.acos(rb / r));
  const halfPitchAngle = (gear.pitchThickness - backlash) / (2 * r);
  /** Semi-angolo del dente al raggio `R` (dal centro del dente al fianco). */
  const halfAngle = (R: number) => halfPitchAngle + invAlpha - involute(pressureAngleAt(rb, R));

  const flankStart = Math.max(rb, rf);
  const rootHalf = halfAngle(flankStart);
  const toothPitch = (2 * Math.PI) / z;
  if (!(rootHalf > 0)) throw new RangeError(`ruota da ${z} denti: dente appuntito già al piede`);
  if (!(rootHalf < toothPitch / 2)) {
    throw new RangeError(`ruota da ${z} denti: dente più largo del passo al piede`);
  }
  // Raggio esterno del fianco: la testa, oppure il punto in cui i due fianchi si incontrano.
  const pointed = halfAngle(ra) <= 0;
  let outer = ra;
  if (pointed) {
    let lo = flankStart;
    let hi = ra;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (halfAngle(mid) > 0) lo = mid;
      else hi = mid;
    }
    outer = lo;
  }
  const radii: number[] = [];
  if (rf < rb) radii.push(rf);
  for (let i = 0; i <= flankPoints; i++) {
    radii.push(flankStart + ((outer - flankStart) * i) / flankPoints);
  }
  const flank = radii.map((radius, i) => ({
    radius,
    // Con il dente appuntito l'ultimo punto è il vertice, sull'asse del dente.
    halfAngle: pointed && i === radii.length - 1 ? 0 : radius <= rb ? rootHalf : halfAngle(radius),
  }));
  return { flank, pointed, tipHalf: pointed ? 0 : halfAngle(ra), rootHalf };
}

/**
 * Contorno di un dente e del vano successivo in coordinate polari `[R, φ]` relative
 * all'asse del dente (`φ` crescente, senso antiorario): fianco destro, arco di testa,
 * fianco sinistro, arco di piede fino al fianco del dente seguente (escluso).
 */
export function spurToothPolar(
  gear: SpurGearGeometry,
  options: ProfileOptions = {},
): [number, number][] {
  const { backlash = 0, flankPoints = 16, arcPoints = 4 } = options;
  const { flank, pointed, tipHalf, rootHalf } = spurToothHalf(gear, backlash, flankPoints);
  const toothPitch = (2 * Math.PI) / gear.teeth;
  const ra = gear.tipRadius;
  const rf = gear.rootRadius;
  const pts: [number, number][] = [];
  const side = pointed ? flank.slice(0, -1) : flank;
  // Fianco destro dal piede alla testa (angolo crescente).
  for (const f of side) pts.push([f.radius, -f.halfAngle]);
  if (pointed) {
    const tip = flank[flank.length - 1];
    if (tip) pts.push([tip.radius, 0]);
  } else {
    for (let j = 1; j < arcPoints; j++) pts.push([ra, -tipHalf + (2 * tipHalf * j) / arcPoints]);
  }
  // Fianco sinistro dalla testa al piede.
  for (const f of [...side].reverse()) pts.push([f.radius, f.halfAngle]);
  // Arco di piede fino al dente successivo.
  const from = rootHalf;
  const to = toothPitch - rootHalf;
  for (let j = 1; j < arcPoints; j++) pts.push([rf, from + ((to - from) * j) / arcPoints]);
  return pts;
}

/**
 * Contorno chiuso della ruota nel suo piano, centrato sull'asse, in senso antiorario.
 * Il dente 0 è centrato sull'asse `+u`. Punti `[u, v]` in mm, senza ripetere il primo
 * né punti duplicati.
 *
 * Se il dente (gioco compreso) si appuntisce prima del cerchio di testa, i fianchi
 * si fermano al raggio in cui si incontrano e il dente termina con un vertice unico.
 * Lancia `RangeError` se il dente è più largo del passo al piede o si appuntisce
 * già sul cerchio base.
 */
export function spurGearProfile(
  gear: SpurGearGeometry,
  options: ProfileOptions = {},
): [number, number][] {
  const tooth = spurToothPolar(gear, options);
  const toothPitch = (2 * Math.PI) / gear.teeth;
  const pts: [number, number][] = [];
  for (let i = 0; i < gear.teeth; i++) {
    const c = i * toothPitch;
    for (const [R, phi] of tooth) pts.push([R * Math.cos(c + phi), R * Math.sin(c + phi)]);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Modalità `from_center_distance`: combinazioni che chiudono un interasse
// ---------------------------------------------------------------------------

export interface SpurProposalQuery {
  /** Interasse imposto dagli alberi (mm). */
  centerDistance: number;
  /** Rapporto desiderato `ω_condotto/ω_motore = z1/z2` (in modulo). */
  ratio: number;
  modules: readonly number[];
  pressureAngleDeg: number;
  minTeeth?: number;
  maxTeeth?: number;
  /** Scarto relativo massimo dal rapporto desiderato. */
  ratioTolerance?: number;
  /** Somma massima degli spostamenti in valore assoluto. */
  maxShiftSum?: number;
  limit?: number;
}

export interface SpurProposal {
  module: number;
  teeth: [number, number];
  profileShift: [number, number];
  ratio: number;
  ratioError: number;
  geometry: SpurPairGeometry;
}

/**
 * Combinazioni di modulo, denti e spostamenti che chiudono `centerDistance`
 * esattamente, senza sottotaglio, con ricoprimento ≥ 1,2 e teste non appuntite.
 * Ordinate per scarto dal rapporto, poi per spostamenti più piccoli (`|x1| + |x2|`,
 * quindi ruote non spostate prima), poi per numero di denti.
 */
export function proposeSpurPairs(q: SpurProposalQuery): SpurProposal[] {
  const { minTeeth = 8, maxTeeth = 150, ratioTolerance = 0.02, maxShiftSum = 1, limit = 10 } = q;
  const alpha = rad(q.pressureAngleDeg);
  const out: SpurProposal[] = [];
  for (const m of q.modules) {
    // Somma dei denti compatibile con l'interasse: cos αw = a0·cos α / a ≤ 1.
    const zSumMax = Math.min(
      Math.floor((2 * q.centerDistance) / (m * Math.cos(alpha))),
      2 * maxTeeth,
    );
    for (let zSum = 2 * minTeeth; zSum <= zSumMax; zSum++) {
      const a0 = (m * zSum) / 2;
      const cosAw = (a0 * Math.cos(alpha)) / q.centerDistance;
      // cos αw = 1 vuol dire αw = 0: inv αw = 0, nessun ingranamento.
      if (!(cosAw > 0 && cosAw < 1)) continue;
      const shiftSum =
        ((involute(Math.acos(cosAw)) - involute(alpha)) * zSum) / (2 * Math.tan(alpha));
      if (Math.abs(shiftSum) > maxShiftSum) continue;
      // Denti della motrice entro la tolleranza sul rapporto: zd / (zSum − zd) ∈ [rLo, rHi].
      const rLo = q.ratio * (1 - ratioTolerance);
      const rHi = q.ratio * (1 + ratioTolerance);
      const zdMin = Math.ceil((zSum * rLo) / (1 + rLo) - 1e-9);
      const zdMax = Math.floor((zSum * rHi) / (1 + rHi) + 1e-9);
      for (let zd = zdMin; zd <= zdMax; zd++) {
        const zn = zSum - zd;
        if (zd < minTeeth || zn < minTeeth || zd > maxTeeth || zn > maxTeeth) continue;
        const ratio = zd / zn;
        const ratioError = Math.abs(ratio - q.ratio) / q.ratio;
        if (ratioError > ratioTolerance) continue;
        // Spostamento prima alla ruota che rischia il sottotaglio, il resto all'altra.
        const xMin1 = minProfileShift(zd, q.pressureAngleDeg);
        const xMin2 = minProfileShift(zn, q.pressureAngleDeg);
        const x1 = Math.max(xMin1, Math.min(shiftSum / 2, shiftSum - xMin2));
        const x2 = shiftSum - x1;
        let geometry: SpurPairGeometry;
        try {
          geometry = spurPairGeometry({
            module: m,
            pressureAngleDeg: q.pressureAngleDeg,
            teeth: [zd, zn],
            profileShift: [x1, x2],
          });
        } catch (e) {
          if (e instanceof RangeError) continue;
          throw e;
        }
        if (geometry.gears.some((g) => g.undercut || g.tipThickness < MIN_TIP_THICKNESS_MODULE * m))
          continue;
        if (geometry.contactRatio < MIN_CONTACT_RATIO) continue;
        out.push({
          module: m,
          teeth: [zd, zn],
          profileShift: [x1, x2],
          ratio,
          ratioError,
          geometry,
        });
      }
    }
  }
  out.sort(
    (p, s) =>
      p.ratioError - s.ratioError ||
      Math.abs(p.profileShift[0]) +
        Math.abs(p.profileShift[1]) -
        (Math.abs(s.profileShift[0]) + Math.abs(s.profileShift[1])) ||
      p.teeth[0] + p.teeth[1] - (s.teeth[0] + s.teeth[1]),
  );
  return out.slice(0, limit);
}
