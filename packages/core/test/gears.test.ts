import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  bevelHeelProfile3D,
  bevelPairGeometry,
  involute,
  involuteInverse,
  MIN_CONTACT_RATIO,
  minProfileShift,
  minShiftSum,
  proposeSpurPairs,
  rad,
  spurGearProfile,
  spurPairGeometry,
} from "../src";

const pair = (z1: number, z2: number, x1 = 0, x2 = 0, m = 1.25, alpha = 20) =>
  spurPairGeometry({ module: m, pressureAngleDeg: alpha, teeth: [z1, z2], profileShift: [x1, x2] });

describe("evolvente", () => {
  it("valori noti", () => {
    expect(involute(rad(20))).toBeCloseTo(0.014904383867336446, 15);
    expect(involuteInverse(0.014904383867336446)).toBeCloseTo(rad(20), 12);
    expect(involuteInverse(0)).toBe(0);
  });

  it("proprietà: l'inversa inverte", () => {
    fc.assert(
      fc.property(fc.double({ min: 0.01, max: 1.3, noNaN: true }), (a) => {
        expect(involuteInverse(involute(a))).toBeCloseTo(a, 10);
      }),
    );
  });
});

describe("coppia cilindrica", () => {
  it("esempio v0.5: 18/36, m 1,25, α 20° (schema_json.md §4.1)", () => {
    const g = pair(18, 36);
    expect(g.centerDistance).toBeCloseTo(33.75, 12);
    expect(g.workingPressureAngleDeg).toBeCloseTo(20, 9);
    expect(g.tipShortening).toBe(0);
    expect(g.gears[0].tipRadius).toBeCloseTo(12.5, 12);
    expect(g.gears[1].tipRadius).toBeCloseTo(23.75, 12);
    expect(g.gears[0].rootRadius).toBeCloseTo(11.25 - 1.5625, 12);
    // ε = (√(12,5² − 10,5715²) + √(23,75² − 21,1431²) − 33,75·sin 20°) / (π·1,25·cos 20°)
    //   = (6,6703 + 10,8180 − 11,5432) / 3,6900 ≈ 1,611
    expect(g.contactRatio).toBeCloseTo(1.611, 3);
    expect(g.gears.some((x) => x.undercut)).toBe(false);
  });

  it("sottotaglio sotto ~17 denti a 20° senza spostamento", () => {
    expect(minProfileShift(17, 20)).toBeCloseTo(1 - (17 * Math.sin(rad(20)) ** 2) / 2, 12);
    expect(pair(12, 40).gears[0].undercut).toBe(true);
    expect(pair(12, 40, 0.3, 0).gears[0].undercut).toBe(false);
  });

  it("proprietà: l'interasse ricostruisce la somma degli spostamenti", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 80 }),
        fc.integer({ min: 8, max: 80 }),
        fc.double({ min: -0.4, max: 0.8, noNaN: true }),
        fc.double({ min: -0.4, max: 0.8, noNaN: true }),
        (z1, z2, x1, x2) => {
          fc.pre(x1 + x2 > minShiftSum(z1 + z2, 20) + 0.05);
          const g = pair(z1, z2, x1, x2, 1);
          const alpha = rad(20);
          const a0 = (z1 + z2) / 2;
          expect(g.centerDistance * Math.cos(rad(g.workingPressureAngleDeg))).toBeCloseTo(
            a0 * Math.cos(alpha),
            9,
          );
          const aw = Math.acos((a0 * Math.cos(alpha)) / g.centerDistance);
          const sum = ((involute(aw) - involute(alpha)) * (z1 + z2)) / (2 * Math.tan(alpha));
          expect(sum).toBeCloseTo(x1 + x2, 9);
          // Il gioco al piede resta almeno 0,25·m: ra1 + rf2 ≤ a − 0,25.
          expect(g.gears[0].tipRadius + g.gears[1].rootRadius).toBeLessThanOrEqual(
            g.centerDistance - 0.25 + 1e-9,
          );
        },
      ),
    );
  });

  it("proprietà: il profilo segue l'evolvente e ha lo spessore atteso al primitivo", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 60 }),
        fc.double({ min: 0, max: 0.5, noNaN: true }),
        fc.double({ min: 0, max: 0.3, noNaN: true }),
        (z, extraShift, backlash) => {
          const x = Math.max(0, minProfileShift(z, 20)) + extraShift;
          const gear = pair(z, 40, x, 0, 1).gears[0];
          const flank = 16;
          const pts = spurGearProfile(gear, { backlash, flankPoints: flank, arcPoints: 4 });
          const radius = (p: [number, number]) => Math.hypot(p[0], p[1]);
          for (const p of pts) {
            expect(radius(p)).toBeGreaterThanOrEqual(gear.rootRadius - 1e-9);
            expect(radius(p)).toBeLessThanOrEqual(gear.tipRadius + 1e-9);
          }
          // Contorno chiuso in senso antiorario, tra cerchio di piede e di testa.
          let area = 0;
          pts.forEach((p, i) => {
            const q = pts[(i + 1) % pts.length] as [number, number];
            area += p[0] * q[1] - q[0] * p[1];
          });
          area /= 2;
          expect(area).toBeGreaterThan(Math.PI * gear.rootRadius ** 2);
          expect(area).toBeLessThan(Math.PI * gear.tipRadius ** 2);
          // Fianco destro del dente 0: φ − inv(α_R) è costante e vale −(s − gioco)/(2r) − inv α.
          const alpha = rad(20);
          const expected =
            -(gear.pitchThickness - backlash) / (2 * gear.pitchRadius) - involute(alpha);
          const start = gear.rootRadius < gear.baseRadius ? 1 : 0;
          for (const p of pts.slice(start, start + flank + 1)) {
            const r = radius(p);
            if (r <= gear.baseRadius) continue;
            const phi = Math.atan2(p[1], p[0]);
            expect(phi - involute(Math.acos(gear.baseRadius / r))).toBeCloseTo(expected, 9);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("proprietà: contorno senza punti duplicati, anche con denti appuntiti dal gioco", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8, max: 40 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 0.6, noNaN: true }),
        (z, extraShift, backlash) => {
          const x = Math.max(0, minProfileShift(z, 20)) + extraShift;
          const gear = pair(z, 40, x, 0, 1).gears[0];
          const pts = spurGearProfile(gear, { backlash, flankPoints: 8, arcPoints: 4 });
          const keys = new Set(pts.map((p) => `${p[0].toFixed(9)},${p[1].toFixed(9)}`));
          expect(keys.size).toBe(pts.length);
          for (const p of pts)
            expect(Math.hypot(p[0], p[1])).toBeLessThanOrEqual(gear.tipRadius + 1e-9);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("dente appuntito: i fianchi si chiudono in un vertice sotto la testa", () => {
    // 8/40 con x = 1 / −0,8: spessore in testa negativo (vedi transmissions.test.ts).
    const gear = pair(8, 40, 1, -0.8, 1).gears[0];
    expect(gear.tipThickness).toBeLessThan(0);
    const pts = spurGearProfile(gear, { flankPoints: 8, arcPoints: 4 });
    const perTooth = pts.length / 8;
    expect(Number.isInteger(perTooth)).toBe(true);
    const apex = pts.reduce((best, p) =>
      Math.hypot(p[0], p[1]) > Math.hypot(best[0], best[1]) ? p : best,
    );
    expect(Math.hypot(apex[0], apex[1])).toBeLessThan(gear.tipRadius);
    // Il vertice del dente 0 sta sulla sua mezzeria (asse +u).
    const apex0 = pts
      .slice(0, perTooth)
      .reduce((b, p) => (Math.hypot(p[0], p[1]) > Math.hypot(b[0], b[1]) ? p : b));
    expect(Math.abs(apex0[1])).toBeLessThan(1e-9);
  });

  it("geometrie impossibili: eccezione esplicita invece di NaN o raggi negativi", () => {
    // Somma nulla ma spostamenti estremi: raggi della ruota 1 negativi.
    expect(() => pair(10, 40, -10, 10, 1)).toThrow(/raggio di piede/);
    // Testa positiva ma piede ≤ 0.
    expect(() => pair(5, 40, -1.5, 1.5, 1)).toThrow(/raggio di piede/);
  });
});

describe("proposte from_center_distance", () => {
  it("ritrova la coppia dell'esempio sull'interasse standard", () => {
    const [best] = proposeSpurPairs({
      centerDistance: 33.75,
      ratio: 0.5,
      modules: [1.25],
      pressureAngleDeg: 20,
    });
    expect(best?.teeth).toEqual([18, 36]);
    expect(Math.abs((best?.profileShift[0] ?? 1) + (best?.profileShift[1] ?? 1))).toBeLessThan(
      1e-9,
    );
  });

  it("interasse con cos αw = 1 (αw = 0): nessuna eccezione, nessuna proposta in quel punto", () => {
    const a = 12 * Math.cos(rad(20)); // m = 1, z1 + z2 = 24
    const proposals = proposeSpurPairs({
      centerDistance: a,
      ratio: 1,
      modules: [1],
      pressureAngleDeg: 20,
    });
    expect(proposals.every((p) => p.teeth[0] + p.teeth[1] !== 24)).toBe(true);
  });

  it("a parità di rapporto preferisce le ruote non spostate (|x1| + |x2|)", () => {
    const proposals = proposeSpurPairs({
      centerDistance: 30,
      ratio: 1,
      modules: [1],
      pressureAngleDeg: 20,
    });
    expect(proposals[0]?.teeth).toEqual([30, 30]);
    const key = (p: (typeof proposals)[number]) => [
      p.ratioError,
      Math.abs(p.profileShift[0]) + Math.abs(p.profileShift[1]),
    ];
    for (let i = 1; i < proposals.length; i++) {
      const [e0, s0] = key(proposals[i - 1] as (typeof proposals)[number]);
      const [e1, s1] = key(proposals[i] as (typeof proposals)[number]);
      expect(
        (e0 as number) < (e1 as number) ||
          ((e0 as number) === (e1 as number) && (s0 as number) <= (s1 as number) + 1e-12),
      ).toBe(true);
    }
  });

  it("con una tolleranza ampia esplora tutti i denti compatibili, non solo ±1", () => {
    const ratio = 0.5;
    const proposals = proposeSpurPairs({
      centerDistance: 45,
      ratio,
      modules: [1],
      pressureAngleDeg: 20,
      ratioTolerance: 0.15,
      limit: 1000,
    });
    const far = proposals.filter((p) => {
      const zSum = p.teeth[0] + p.teeth[1];
      return Math.abs(p.teeth[0] - Math.round((zSum * ratio) / (1 + ratio))) >= 2;
    });
    expect(far.length).toBeGreaterThan(0);
    for (const p of proposals) expect(p.ratioError).toBeLessThanOrEqual(0.15 + 1e-12);
  });

  it("su un interasse non standard chiude la distanza con lo spostamento", () => {
    const proposals = proposeSpurPairs({
      centerDistance: 35,
      ratio: 0.5,
      modules: [1, 1.25],
      pressureAngleDeg: 20,
    });
    expect(proposals.length).toBeGreaterThan(0);
    for (const p of proposals) {
      expect(p.geometry.centerDistance).toBeCloseTo(35, 9);
      expect(p.ratioError).toBeLessThanOrEqual(0.02);
      expect(p.geometry.contactRatio).toBeGreaterThanOrEqual(MIN_CONTACT_RATIO);
      expect(p.geometry.gears.some((g) => g.undercut)).toBe(false);
    }
    const errors = proposals.map((p) => p.ratioError);
    expect([...errors].sort((a, b) => a - b)).toEqual(errors);
  });
});

describe("coppia conica a 90°", () => {
  it("coni primitivi, generatrice e talloni", () => {
    const g = bevelPairGeometry({ module: 1, pressureAngleDeg: 20, faceWidth: 5, teeth: [16, 32] });
    expect(g.gears[0].pitchAngleDeg).toBeCloseTo((Math.atan(0.5) * 180) / Math.PI, 12);
    expect(g.gears[0].pitchAngleDeg + g.gears[1].pitchAngleDeg).toBeCloseTo(90, 12);
    expect(g.coneDistance).toBeCloseTo(0.5 * Math.hypot(16, 32), 12);
    // Il primitivo al tallone di ciascuna ruota dista dal vertice il raggio primitivo dell'altra.
    expect(g.gears[0].heelDistance).toBeCloseTo(16, 12);
    expect(g.gears[1].heelDistance).toBeCloseTo(8, 12);
    expect(g.gears[0].virtualTeeth).toBeCloseTo(16 / Math.cos(Math.atan(0.5)), 12);
    expect(g.gears.some((x) => x.undercut)).toBe(false);
    expect(g.contactRatio).toBeGreaterThan(MIN_CONTACT_RATIO);
    expect(g.faceTooWide).toBe(false);
  });

  it("fascia non minore della generatrice: raggio interno mai negativo", () => {
    const g = bevelPairGeometry({
      module: 1,
      pressureAngleDeg: 20,
      faceWidth: 20,
      teeth: [16, 32],
    });
    expect(g.faceExceedsCone).toBe(true);
    expect(g.gears.every((x) => x.innerTipRadius >= 0)).toBe(true);
  });

  it("fascia oltre un terzo della generatrice", () => {
    expect(
      bevelPairGeometry({ module: 1, pressureAngleDeg: 20, faceWidth: 8, teeth: [16, 32] })
        .faceTooWide,
    ).toBe(true);
  });
});

describe("conica: contorno dei denti al tallone (D008)", () => {
  const polar = (p: [number, number, number]) => ({
    rho: Math.hypot(p[0], p[1]),
    z: p[2],
    phi: Math.atan2(p[1], p[0]),
  });
  /** Area (con segno) della proiezione assiale del contorno. */
  const projectedArea = (pts: [number, number, number][]) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i] as [number, number, number];
      const [x2, y2] = pts[(i + 1) % pts.length] as [number, number, number];
      a += x1 * y2 - x2 * y1;
    }
    return a / 2;
  };

  it.each([
    [10, 40],
    [16, 24],
    [20, 20],
    [24, 16],
    [40, 10],
  ])("testa a tipRadius e piede a r − h_f·cos δ sul cono posteriore (%i/%i)", (z1, z2) => {
    const m = 1.5;
    const pair = bevelPairGeometry({
      module: m,
      pressureAngleDeg: 20,
      faceWidth: 5,
      teeth: [z1, z2],
    });
    const g = pair.gears[0];
    const d = rad(g.pitchAngleDeg);
    const pts = bevelHeelProfile3D(pair, 0, { backlash: 0.05 }).map(polar);
    const rhoMax = Math.max(...pts.map((p) => p.rho));
    const rhoMin = Math.min(...pts.map((p) => p.rho));
    expect(rhoMax).toBeCloseTo(g.tipRadius, 9);
    expect(rhoMin).toBeCloseTo(g.pitchRadius - 1.25 * m * Math.cos(d), 9);
    const tip = pts.find((p) => Math.abs(p.rho - g.tipRadius) < 1e-9);
    expect(tip?.z).toBeCloseTo(m * Math.sin(d), 9);
    const root = pts.find((p) => Math.abs(p.rho - rhoMin) < 1e-9);
    expect(root?.z).toBeCloseTo(-1.25 * m * Math.sin(d), 9);
  });

  it("gioco: denti più sottili, contorno antiorario", () => {
    const pair = bevelPairGeometry({
      module: 1.5,
      pressureAngleDeg: 20,
      faceWidth: 5,
      teeth: [16, 24],
    });
    const tight = bevelHeelProfile3D(pair, 0);
    const loose = bevelHeelProfile3D(pair, 0, { backlash: 0.125 });
    expect(projectedArea(tight)).toBeGreaterThan(0);
    expect(projectedArea(loose)).toBeLessThan(projectedArea(tight));
  });

  it("proprietà: ogni punto sta sul cono posteriore, z ripetuto per dente, φ monotono", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 12, max: 60 }),
        fc.integer({ min: 12, max: 60 }),
        fc.constantFrom(0 as const, 1 as const),
        fc.double({ min: 0.5, max: 3, noNaN: true }),
        fc.double({ min: 0, max: 0.1, noNaN: true }),
        (z1, z2, i, m, backlashModules) => {
          const pair = bevelPairGeometry({
            module: m,
            pressureAngleDeg: 20,
            faceWidth: 3 * m,
            teeth: [z1, z2],
          });
          const g = pair.gears[i];
          const d = rad(g.pitchAngleDeg);
          const raw = bevelHeelProfile3D(pair, i, { backlash: backlashModules * m });
          expect(raw.length % g.teeth).toBe(0);
          const pts = raw.map(polar);
          // Cono posteriore: (ρ − r)·sin δ = z·cos δ, perpendicolare al cono primitivo.
          for (const p of pts) {
            expect((p.rho - g.pitchRadius) * Math.sin(d) - p.z * Math.cos(d)).toBeCloseTo(0, 9);
            expect(p.rho).toBeLessThanOrEqual(g.tipRadius + 1e-9);
          }
          // Angolo cumulato strettamente crescente per un giro esatto (contorno semplice CCW).
          let total = 0;
          for (let k = 0; k < pts.length; k++) {
            const a = pts[k] as { phi: number };
            const b = pts[(k + 1) % pts.length] as { phi: number };
            let dphi = b.phi - a.phi;
            while (dphi <= -Math.PI) dphi += 2 * Math.PI;
            while (dphi > Math.PI) dphi -= 2 * Math.PI;
            expect(dphi).toBeGreaterThanOrEqual(-1e-12);
            total += dphi;
          }
          expect(total).toBeCloseTo(2 * Math.PI, 9);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("golden: profilo ruota cilindrica (D008)", () => {
  it("mantiene stabile il contorno del pignone 18 denti m=1,25 con gioco 0,09 mm", () => {
    const g = spurPairGeometry({
      module: 1.25,
      pressureAngleDeg: 20,
      teeth: [18, 36],
      profileShift: [0, 0],
    });
    const pts = spurGearProfile(g.gears[0], { backlash: 0.09 });
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i] as [number, number];
      const [x2, y2] = pts[(i + 1) % pts.length] as [number, number];
      area += x1 * y2 - x2 * y1;
    }
    area /= 2;
    const roundPt = (p: [number, number] | undefined) =>
      p ? [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))] : null;

    expect(pts).toHaveLength(756);
    expect(area).toBeCloseTo(381.979053, 5);
    expect(roundPt(pts[0])).toEqual([9.640856, -0.949503]);
    expect(roundPt(pts[18])).toEqual([12.498586, -0.188013]);
    expect(roundPt(pts[20])).toEqual([12.498586, 0.188013]);
    expect(roundPt(pts[pts.length / 2])).toEqual([-9.640856, 0.949503]);
    expect(roundPt(pts[pts.length - 1])).toEqual([9.597585, -1.31682]);
  });
});
