/**
 * @fileoverview Math that gives the same bits on every engine. `Math.sin`, `Math.exp`,
 * `**`, and their kin may round the last bit either way, and one such bit can tip a stroke
 * over a pixel edge or a threshold and change every stroke after it. These use only
 * `+ - * /` and `Math.sqrt`, which IEEE 754 fixes to the last bit, and agree with the
 * built-ins to about 15 digits.
 * @module math/portable
 */

/** ln 2 and π / 2 split in two: the high part has spare low bits, so a whole multiple of it is exact. */
const LN2_HI = 0.6931471803691238;
const LN2_LO = 1.9082149292705877e-10;
const QUARTER_HI = 1.570796325802803;
const QUARTER_LO = 9.920935796805404e-10;

/** 2^-1022 to 2^1023, by doubling and halving from 1. */
const EXPONENT_BIAS = 1022;
const POWERS_OF_2 = new Float64Array(2046);
POWERS_OF_2[EXPONENT_BIAS] = 1;
for (let i = EXPONENT_BIAS + 1; i < POWERS_OF_2.length; i++)
  POWERS_OF_2[i] = POWERS_OF_2[i - 1]! * 2;
for (let i = EXPONENT_BIAS - 1; i >= 0; i--) POWERS_OF_2[i] = POWERS_OF_2[i + 1]! / 2;

const float = new DataView(new ArrayBuffer(8));

/** e^x, for x below 709. */
export function exp(x: number): number {
  if (x < -700) return 0;
  const k = Math.round(x / Math.LN2);
  const r = x - k * LN2_HI - k * LN2_LO;
  // the series of e^r for |r| up to ln 2 / 2: 1 + r + r²/2! + … + r¹²/12!
  let sum = 1 / 39916800 + r * (1 / 479001600);
  sum = 1 / 40320 + r * (1 / 362880 + r * (1 / 3628800 + r * sum));
  sum = 1 / 120 + r * (1 / 720 + r * (1 / 5040 + r * sum));
  sum = 1 + r * (1 + r * (1 / 2 + r * (1 / 6 + r * (1 / 24 + r * sum))));
  return sum * POWERS_OF_2[EXPONENT_BIAS + k]!;
}

/** Natural logarithm of x, from 1e-307 to 1e307. */
export function log(x: number): number {
  float.setFloat64(0, x);
  let k = (float.getUint32(0) >>> 20) - 1023;
  let m = x * POWERS_OF_2[EXPONENT_BIAS - k]!;
  if (m > Math.SQRT2) {
    m /= 2;
    k++;
  }
  // ln m = 2 atanh((m - 1) / (m + 1)), a series in a fraction no larger than 0.172
  const f = (m - 1) / (m + 1);
  const f2 = f * f;
  let sum = 1 / 15 + f2 * (1 / 17 + f2 * (1 / 19 + f2 * (1 / 21)));
  sum = 1 / 7 + f2 * (1 / 9 + f2 * (1 / 11 + f2 * (1 / 13 + f2 * sum)));
  sum = 1 + f2 * (1 / 3 + f2 * (1 / 5 + f2 * sum));
  return k * LN2_HI + (2 * f * sum + k * LN2_LO);
}

/** x^y for x ≥ 0 and y > 0. */
export function pow(x: number, y: number): number {
  return x === 0 ? 0 : exp(y * log(x));
}

/** x^n for a whole n ≥ 0. */
export function powInt(x: number, n: number): number {
  let out = 1;
  for (let square = x, left = n; left > 0; left >>= 1, square *= square)
    if (left & 1) out *= square;
  return out;
}

/** Sine of x radians plus `quarters` quarter turns. */
function sineOf(x: number, quarters: number): number {
  const k = Math.round(x / (Math.PI / 2));
  const r = x - k * QUARTER_HI - k * QUARTER_LO;
  const r2 = r * r;
  const quadrant = (k + quarters) & 3;
  // the series of sin r and cos r for |r| up to π / 4, out to r¹⁵ / 15! and r¹⁶ / 16!
  let sum: number;
  if (quadrant % 2 === 0) {
    sum = 1 / 362880 - r2 * (1 / 39916800 - r2 * (1 / 6227020800 - r2 * (1 / 1307674368000)));
    sum = r * (1 - r2 * (1 / 6 - r2 * (1 / 120 - r2 * (1 / 5040 - r2 * sum))));
  } else {
    sum = 1 / 3628800 - r2 * (1 / 479001600 - r2 * (1 / 87178291200 - r2 * (1 / 20922789888000)));
    sum = 1 - r2 * (1 / 2 - r2 * (1 / 24 - r2 * (1 / 720 - r2 * (1 / 40320 - r2 * sum))));
  }
  return quadrant < 2 ? sum : -sum;
}

/** Sine of x in radians, for |x| up to a few million. */
export function sin(x: number): number {
  return sineOf(x, 0);
}

/** Cosine of x in radians, for |x| up to a few million. */
export function cos(x: number): number {
  return sineOf(x, 1);
}

/** Angle of the vector (x, y) in radians, from -π to π; 0 for a zero vector. */
export function atan2(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  // halving the angle twice leaves a tangent below 0.2 for the series
  let t = Math.min(ax, ay) / Math.max(ax, ay);
  for (let i = 0; i < 2; i++) t /= 1 + Math.sqrt(1 + t * t);
  const t2 = t * t;
  let sum = 1 / 13 - t2 * (1 / 15 - t2 * (1 / 17 - t2 * (1 / 19 - t2 * (1 / 21))));
  sum = 1 - t2 * (1 / 3 - t2 * (1 / 5 - t2 * (1 / 7 - t2 * (1 / 9 - t2 * (1 / 11 - t2 * sum)))));
  let angle = 4 * t * sum;
  if (ay > ax) angle = Math.PI / 2 - angle;
  if (x < 0) angle = Math.PI - angle;
  return y < 0 ? -angle : angle;
}

/**
 * Length of a bounded canvas vector. Preserves the original journals' rounding: square
 * the larger component, then add the smaller square with one rounding (as in a fused
 * multiply-add) before taking the square root.
 */
export function length2D(x: number, y: number): number {
  const a = Math.max(Math.abs(x), Math.abs(y));
  const b = Math.min(Math.abs(x), Math.abs(y));
  if (b === 0) return a;
  // Subpixel deltas can be arbitrarily small. Scale by a power of two before squaring.
  if (a < 2 ** -500) return length2D(a * 2 ** 600, b * 2 ** 600) * 2 ** -600;

  const aa = a * a;
  const bb = b * b;
  const sum = aa + bb;
  const sumError = bb - (sum - aa);
  // Dekker split (2^27 + 1 for binary64) recovers the low bits lost in b * b.
  const split = (2 ** 27 + 1) * b;
  const hi = split - (split - b);
  const lo = b - hi;
  const squareError = hi * hi - bb + 2 * hi * lo + lo * lo;
  return Math.sqrt(sum + (sumError + squareError));
}
