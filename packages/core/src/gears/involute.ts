/** Funzione evolvente e sua inversa (angoli in radianti). */

/** `inv(α) = tan α − α`. */
export function involute(alpha: number): number {
  return Math.tan(alpha) - alpha;
}

/**
 * Angolo `α ∈ [0, π/2)` con `inv(α) = value`, per Newton
 * (`d inv/dα = tan²α`), partendo dall'approssimazione `α ≈ (3·value)^(1/3)`.
 */
export function involuteInverse(value: number): number {
  if (!(value >= 0)) throw new RangeError(`evolvente inversa di un valore negativo: ${value}`);
  if (value === 0) return 0;
  let a = Math.min(Math.cbrt(3 * value), 1.5);
  for (let i = 0; i < 60; i++) {
    const t = Math.tan(a);
    const step = (t - a - value) / (t * t);
    a = Math.min(Math.max(a - step, 1e-9), Math.PI / 2 - 1e-9);
    if (Math.abs(step) < 1e-15) break;
  }
  return a;
}

/** Angolo di pressione del profilo al raggio `r` di una ruota con raggio base `rb`. */
export function pressureAngleAt(rb: number, r: number): number {
  if (!(r > 0 && rb > 0)) throw new RangeError(`raggi non positivi: rb ${rb}, r ${r}`);
  return Math.acos(Math.min(1, rb / r));
}

export const deg = (rad: number): number => (rad * 180) / Math.PI;
export const rad = (degrees: number): number => (degrees * Math.PI) / 180;
