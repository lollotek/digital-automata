/**
 * Frazioni esatte per i rapporti di trasmissione.
 *
 * I rapporti derivano dai numeri di denti (interi), quindi si possono tenere
 * esatti: il periodo macchina (spec.md §3.1) è `360° × mcm(denominatori)` e un
 * errore di arrotondamento lo renderebbe sbagliato. Se un risultato supera
 * `Number.MAX_SAFE_INTEGER` le funzioni lanciano `RangeError` invece di perdere
 * precisione: chi le usa (il grafo) lo trasforma in diagnostica.
 */

/** Frazione ridotta ai minimi termini: `den > 0`, il segno sta in `num`. */
export interface Rational {
  readonly num: number;
  readonly den: number;
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/** Minimo comune multiplo; `RangeError` se supera `Number.MAX_SAFE_INTEGER`. */
export function lcm(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  const m = Math.abs((a / gcd(a, b)) * b);
  if (!Number.isSafeInteger(m))
    throw new RangeError(`mcm(${a}, ${b}) oltre il limite degli interi`);
  return m;
}

export function rational(num: number, den = 1): Rational {
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || den === 0) {
    throw new RangeError(`frazione non valida: ${num}/${den}`);
  }
  const g = gcd(num, den) || 1;
  const sign = den < 0 ? -1 : 1;
  // `+ 0` normalizza -0 in 0.
  return { num: (sign * num) / g + 0, den: (sign * den) / g };
}

export const ONE = rational(1);

export function mul(a: Rational, b: Rational): Rational {
  // Riduzione incrociata prima del prodotto: tiene piccoli i numeri intermedi.
  const g1 = gcd(a.num, b.den) || 1;
  const g2 = gcd(b.num, a.den) || 1;
  return rational((a.num / g1) * (b.num / g2), (a.den / g2) * (b.den / g1));
}

export function div(a: Rational, b: Rational): Rational {
  if (b.num === 0) throw new RangeError("divisione per zero");
  return mul(a, rational(b.den, b.num));
}

export function neg(a: Rational): Rational {
  return rational(-a.num, a.den);
}

export function abs(a: Rational): Rational {
  return rational(Math.abs(a.num), a.den);
}

export function toNumber(a: Rational): number {
  return a.num / a.den;
}

/** `"1/2"`, `"-3/4"`, `"2"`. */
export function formatRational(a: Rational): string {
  return a.den === 1 ? `${a.num}` : `${a.num}/${a.den}`;
}
