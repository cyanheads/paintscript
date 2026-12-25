/**
 * @fileoverview 8-band reflectance spectra: sRGB decomposes into seven basis spectra
 * (white, red, green, blue, cyan, magenta, yellow), and a 3×8 band→linear-sRGB matrix, what
 * a standard observer sees of each band under daylight, maps spectra back.
 * Bands run 400→700 nm in 37.5 nm steps.
 * @module color/spectrum
 */

import { exp } from '../math/portable.js';
import { linearToByte, toLinear } from './srgb.js';

/** Number of spectral bands. */
export const NB = 8;
/** Floor for reflectance, so K/S stays finite. */
export const RMIN = 0.002;
/** Ceiling for reflectance below a perfect diffuser. */
export const RMAX = 0.998;

function lobe(l: number, mu: number, s1: number, s2: number): number {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return exp(-0.5 * t * t);
}

/** CIE 1931 2° color-matching functions, Wyman–Sloan–Shirley multi-lobe fit. */
function cmf(l: number): [number, number, number] {
  return [
    1.056 * lobe(l, 599.8, 37.9, 31.0) +
      0.362 * lobe(l, 442.0, 16.0, 26.7) -
      0.065 * lobe(l, 501.1, 20.4, 26.2),
    0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1),
    1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8),
  ];
}

/** CIE standard illuminant D65, relative power every 10 nm from 400 to 700. */
const D65 = [
  82.7549, 91.486, 93.4318, 86.6823, 104.865, 117.008, 117.812, 114.861, 115.923, 108.811, 109.354,
  107.802, 104.79, 107.689, 104.405, 104.046, 100, 96.3342, 95.788, 88.6856, 90.0062, 89.5991,
  87.6987, 83.2886, 83.6992, 80.0268, 80.2146, 82.2778, 78.2842, 69.7213, 71.6091,
];

/** D65 at a wavelength from 400 up to 700 nm, interpolated. */
function daylight(l: number): number {
  const x = (l - 400) / 10;
  const i = Math.floor(x);
  return D65[i]! + (D65[i + 1]! - D65[i]!) * (x - i);
}

const XYZ_TO_RGB = [
  [3.2406, -1.5372, -0.4986],
  [-0.9689, 1.8758, 0.0415],
  [0.0557, -0.204, 1.057],
];

type BasisName = 'W' | 'R' | 'G' | 'B' | 'C' | 'M' | 'Y';

/**
 * Basis reflectance spectra: for each corner of sRGB, the smoothest curve between `RMIN` and
 * 1 (least sum of squared steps between bands) that `SPEC_TO_RGB` maps to it. Eight bands
 * can't quite reach pure green or magenta, so those land within 0.005 in linear light.
 *
 * Yellow is set by hand. Its smoothest curve swallows violet and blue whole, which no yellow
 * paint does, and then every tint of it leans green. This one keeps 3% there and rises later,
 * which still brings blue out at 0.
 */
const BASIS: Record<BasisName, readonly number[]> = {
  W: [1, 1, 1, 1, 1, 1, 1, 1],
  R: [0.069, 0.004, 0.002, 0.002, 0.012, 0.874, 1, 1],
  G: [0.002, 0.002, 0.557, 1, 1, 0.074, 0.002, 0.002],
  B: [1, 0.984, 0.408, 0.002, 0.002, 0.008, 0.055, 0.058],
  C: [0.93, 0.995, 1, 1, 0.984, 0.128, 0.002, 0.002],
  M: [1, 1, 0.433, 0.002, 0.002, 0.922, 1, 1],
  Y: [0.03, 0.03, 0.45, 1, 1, 1, 1, 1],
};

/**
 * 3×8 band→linear-sRGB matrix: the color-matching functions under D65, summed over each
 * band, with each row scaled so a perfect white comes back exactly white.
 */
function buildMatrix(): number[][] {
  const xyz = [0, 1, 2].map(() => new Array<number>(NB).fill(0));
  for (let b = 0; b < NB; b++)
    for (let l = 400 + b * 37.5; l < 400 + (b + 1) * 37.5; l += 0.5) {
      const c = cmf(l);
      for (let k = 0; k < 3; k++) xyz[k]![b]! += c[k]! * daylight(l);
    }
  return XYZ_TO_RGB.map((row) => {
    const bands = Array.from({ length: NB }, (_, b) =>
      row.reduce((sum, v, k) => sum + v * xyz[k]![b]!, 0),
    );
    const white = bands.reduce((sum, v) => sum + v, 0);
    return bands.map((v) => v / white);
  });
}

const SPEC_TO_RGB = buildMatrix();
/** Band→linear-red row of the matrix. */
export const M_R = Float32Array.from(SPEC_TO_RGB[0]!);
/** Band→linear-green row of the matrix. */
export const M_G = Float32Array.from(SPEC_TO_RGB[1]!);
/** Band→linear-blue row of the matrix. */
export const M_B = Float32Array.from(SPEC_TO_RGB[2]!);

/**
 * Linear sRGB (each 0–1) to a reflectance spectrum: white, then the secondary and
 * primary bases. Out-of-range input is clamped per channel first.
 */
export function linearRgbToSpectrum(rIn: number, gIn: number, bIn: number): Float32Array {
  const out = new Float32Array(NB);
  let r = Math.min(1, Math.max(0, rIn));
  let g = Math.min(1, Math.max(0, gIn));
  let b = Math.min(1, Math.max(0, bIn));
  const w = Math.min(r, g, b);
  r -= w;
  g -= w;
  b -= w;
  const c = Math.min(g, b);
  const m = Math.min(r, b);
  const y = Math.min(r, g);
  const rr = Math.max(0, Math.min(r - b, r - g));
  const gg = Math.max(0, Math.min(g - b, g - r));
  const bb = Math.max(0, Math.min(b - g, b - r));
  for (let i = 0; i < NB; i++) {
    const v =
      w * BASIS.W[i]! +
      c * BASIS.C[i]! +
      m * BASIS.M[i]! +
      y * BASIS.Y[i]! +
      rr * BASIS.R[i]! +
      gg * BASIS.G[i]! +
      bb * BASIS.B[i]!;
    out[i] = Math.min(RMAX, Math.max(RMIN, v));
  }
  return out;
}

/** Reflectance spectrum to linear sRGB (unclamped). */
export function spectrumToLinearRgb(R: ArrayLike<number>): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < NB; i++) {
    r += M_R[i]! * R[i]!;
    g += M_G[i]! * R[i]!;
    b += M_B[i]! * R[i]!;
  }
  return [r, g, b];
}

/** `#rrggbb` (or `#rgb`) to its 8-bit channels; undefined when the string is not a hex color. */
export function parseHex(hex: string): [number, number, number] | undefined {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  const h = m?.[1];
  if (h === undefined) return undefined;
  const full = h.length === 3 ? `${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}` : h;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

/** 8-bit sRGB channels to a reflectance spectrum. */
export function bytesToSpectrum(r: number, g: number, b: number): Float32Array {
  return linearRgbToSpectrum(toLinear(r / 255), toLinear(g / 255), toLinear(b / 255));
}

/** Reflectance spectrum to `#rrggbb`. */
export function spectrumToHex(R: ArrayLike<number>): string {
  const [r, g, b] = spectrumToLinearRgb(R);
  const e = (v: number) => linearToByte(v).toString(16).padStart(2, '0');
  return `#${e(r)}${e(g)}${e(b)}`;
}
