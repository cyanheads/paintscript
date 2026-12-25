/**
 * @fileoverview OKLab (Björn Ottosson, 2020) to and from linear sRGB.
 * @module color/oklab
 */

import { pow, powInt } from '../math/portable.js';

/** Linear sRGB to OKLab `[L, a, b]`. */
export function linearRgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = pow(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b, 1 / 3);
  const m = pow(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b, 1 / 3);
  const s = pow(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b, 1 / 3);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab to linear sRGB (unclamped; colors outside the sRGB gamut go below 0 or above 1). */
export function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
  const l = powInt(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = powInt(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = powInt(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** Euclidean distance between two OKLab colors. */
export function oklabDistance(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return Math.sqrt(powInt(a[0] - b[0], 2) + powInt(a[1] - b[1], 2) + powInt(a[2] - b[2], 2));
}
