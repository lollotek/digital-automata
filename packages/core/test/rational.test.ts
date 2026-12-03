import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { div, formatRational, gcd, lcm, mul, neg, rational, toNumber } from "../src";

const int = fc.integer({ min: -500, max: 500 });
const nonZero = int.filter((n) => n !== 0);

describe("frazioni esatte", () => {
  it("riduce ai minimi termini con il segno al numeratore", () => {
    expect(rational(18, 36)).toEqual({ num: 1, den: 2 });
    expect(rational(4, -6)).toEqual({ num: -2, den: 3 });
    expect(rational(0, -7)).toEqual({ num: 0, den: 1 });
    expect(formatRational(rational(-6, 3))).toBe("-2");
  });

  it("rifiuta denominatore nullo e non interi", () => {
    expect(() => rational(1, 0)).toThrow(RangeError);
    expect(() => rational(0.5, 1)).toThrow(RangeError);
  });

  it("mcd e mcm", () => {
    expect(gcd(18, 36)).toBe(18);
    expect(lcm(4, 6)).toBe(12);
    expect(lcm(17, 53)).toBe(901);
  });

  it("proprietà: prodotto e quoziente coerenti con i numeri reali, sempre ridotti", () => {
    fc.assert(
      fc.property(int, nonZero, int, nonZero, (a, b, c, d) => {
        const x = rational(a, b);
        const y = rational(c, d);
        const p = mul(x, y);
        expect(toNumber(p)).toBeCloseTo((a / b) * (c / d), 9);
        expect(gcd(p.num, p.den) === 1 || p.num === 0).toBe(true);
        expect(p.den).toBeGreaterThan(0);
        if (c !== 0) expect(mul(div(x, y), y)).toEqual(x);
        expect(neg(neg(x))).toEqual(x);
      }),
    );
  });
});
