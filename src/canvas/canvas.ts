/**
 * @fileoverview The canvas: a primed weave with a dry base (reflectance and height per
 * pixel) under one wet film (K, S, volume, and cover per pixel). Strokes mix into the wet
 * film; `dry()` composites it into the base, fixing color and keeping relief.
 * @module canvas/canvas
 */

import { NB, RMIN } from '../color/spectrum.js';
import { exp, sin } from '../math/portable.js';
import { layer } from '../paint/kubelka-munk.js';
import { hashSeed, type Rng, rng } from '../random/rng.js';

/** Height added to the base per unit of dried film volume. */
const HEIGHT_PER_VOLUME = 0.55;

/** Canvas surface texture. `smooth` is a gessoed panel with no tooth; `paper` is isotropic cold-press grain. */
export type Texture = 'smooth' | 'fine_weave' | 'coarse_weave' | 'paper';

/** Every texture, for validation. */
export const TEXTURES: readonly Texture[] = ['smooth', 'fine_weave', 'coarse_weave', 'paper'];

/** Texture period (px) and height relative to `fine_weave`. */
const TEXTURE_PARAMS: Record<Texture, { amp: number; period: number }> = {
  smooth: { amp: 0, period: 6 },
  fine_weave: { amp: 1, period: 6 },
  coarse_weave: { amp: 1.6, period: 10 },
  paper: { amp: 0.85, period: 6 },
};

const NOISE_GX = [1, -1, 1, -1, 1, -1, 0, 0];
const NOISE_GY = [1, 1, -1, -1, 0, 0, 1, -1];

/** Seeded 2D gradient noise in [-1, 1] on a unit lattice, for irregular weave and paper grain. */
function makeNoise2D(seed: number): (x: number, y: number) => number {
  const r = rng(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = p[i]!;
    p[i] = p[j]!;
    p[j] = t;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255]!;
  return (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const X = xi & 255;
    const Y = yi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const g = (h: number, dx: number, dy: number) => NOISE_GX[h & 7]! * dx + NOISE_GY[h & 7]! * dy;
    const n00 = g(perm[perm[X]! + Y]!, xf, yf);
    const n10 = g(perm[perm[X + 1]! + Y]!, xf - 1, yf);
    const n01 = g(perm[perm[X]! + Y + 1]!, xf, yf - 1);
    const n11 = g(perm[perm[X + 1]! + Y + 1]!, xf - 1, yf - 1);
    return (n00 + (n10 - n00) * u) * (1 - v) + (n01 + (n11 - n01) * u) * v;
  };
}

/**
 * Seeded thread sequence covering `[minPos, maxPos]`: each thread gets its own width
 * and peak height so woven canvas has irregular grain rather than a checkerboard.
 */
interface ThreadAxis {
  edges: Float32Array;
  heights: Float32Array;
}

function buildThreads(span: number, period: number, r: Rng): ThreadAxis {
  const pad = period * 2;
  const edges: number[] = [-pad];
  const heights: number[] = [];
  let pos = -pad;
  while (pos < span + pad) {
    pos += period * (0.76 + r() * 0.48);
    edges.push(pos);
    heights.push(0.72 + r() * 0.56);
  }
  return { edges: Float32Array.from(edges), heights: Float32Array.from(heights) };
}

/** Locate the thread containing `coord`, returning its index, 0–1 phase across the thread, and height. */
function sampleThread(axis: ThreadAxis, coord: number): [number, number, number] {
  const { edges, heights } = axis;
  const maxIdx = heights.length - 1;
  let lo = 0;
  let hi = maxIdx;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (edges[mid]! <= coord) lo = mid;
    else hi = mid - 1;
  }
  const start = edges[lo]!;
  const end = edges[lo + 1]!;
  const u = Math.min(1, Math.max(0, (coord - start) / Math.max(1e-3, end - start)));
  return [lo, u, heights[lo]!];
}

/** Peak weave height of `fine_weave`; the weave at a pixel divided by this × amp is its height 0–1. */
export const WEAVE_HEIGHT = 0.1;

/** An axis-aligned pixel rectangle; x1 and y1 exclusive. */
export interface PixelRect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** The smallest rectangle holding both; null only when both are. Returns an argument as is when the other is null. */
export function unionRect(a: PixelRect | null, b: PixelRect | null): PixelRect | null {
  if (!a) return b;
  if (!b) return a;
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

/** Physical state of one canvas. Pixel arrays are row-major, spectra interleaved by band. */
export class Canvas {
  readonly width: number;
  readonly height: number;
  readonly seed: number;
  /** Dry reflectance per pixel and band. */
  readonly baseR: Float32Array;
  /** Dry surface height per pixel (weave plus dried paint). */
  readonly baseH: Float32Array;
  /** Weave height per pixel. */
  readonly weave: Float32Array;
  /** Wet film absorption per unit volume, per pixel and band. */
  readonly K: Float32Array;
  /** Wet film scattering per unit volume, per pixel and band. */
  readonly S: Float32Array;
  /** Wet film volume per pixel; 0 is dry. */
  readonly V: Float32Array;
  /**
   * Share of each pixel its wet film lies on, 0–1: below 1 only where a line or point
   * finer than the pixel grid left the rest of the pixel bare. Meaningless where V is 0.
   */
  readonly cover: Float32Array;
  /** Weave height relative to `fine_weave` (0 on a smooth panel). */
  readonly weaveAmp: number;
  /**
   * Per-pixel scratch the stroke kernel uses to measure one stroke: values at or above
   * 4 × the stroke's number mark pixels it visited (+1), painted (+2), or both (+3).
   */
  readonly mark: Int32Array;
  /** Strokes laid on this canvas, the counter that seeds each stroke's randomness. */
  strokeTotal = 0;

  /** A fresh primed canvas: every pixel the `ground` spectrum, over the `texture` weave. */
  constructor(width: number, height: number, ground: Float32Array, seed: number, texture: Texture) {
    this.width = width;
    this.height = height;
    this.seed = seed;
    const n = width * height;
    this.baseR = new Float32Array(n * NB);
    this.baseH = new Float32Array(n);
    this.weave = new Float32Array(n);
    this.K = new Float32Array(n * NB);
    this.S = new Float32Array(n * NB);
    this.V = new Float32Array(n);
    this.cover = new Float32Array(n);
    this.mark = new Int32Array(n);
    const { amp: weaveAmp, period: T } = TEXTURE_PARAMS[texture];
    this.weaveAmp = weaveAmp;
    const r = rng(seed);
    if (texture === 'smooth') {
      for (let i = 0; i < n; i++) this.baseR.set(ground, i * NB);
    } else if (texture === 'paper') {
      const nCoarse = makeNoise2D(hashSeed(seed, 0x70617031));
      const nMed = makeNoise2D(hashSeed(seed, 0x70617032));
      const nFine = makeNoise2D(hashSeed(seed, 0x70617033));
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const i = y * width + x;
          this.baseR.set(ground, i * NB);
          const v =
            0.45 * nCoarse(x / 13, y / 13) +
            0.38 * nMed(x / 4.5, y / 4.5) +
            0.17 * nFine(x / 1.9, y / 1.9);
          const grain = Math.min(1.15, Math.max(0, 0.5 + 0.72 * v));
          const h = (grain * WEAVE_HEIGHT + r() * 0.015) * weaveAmp;
          this.weave[i] = h;
          this.baseH[i] = h;
        }
    } else {
      const warpThreads = buildThreads(width, T, r);
      const weftThreads = buildThreads(height, T, r);
      const driftX = makeNoise2D(hashSeed(seed, 0x77656131));
      const driftY = makeNoise2D(hashSeed(seed, 0x77656132));
      const slubNoise = makeNoise2D(hashSeed(seed, 0x77656133));
      const driftAmp = T * 0.65;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const i = y * width + x;
          this.baseR.set(ground, i * NB);
          const wx = x + driftX(x / (T * 14), y / (T * 18)) * driftAmp;
          const wy = y + driftY(x / (T * 18), y / (T * 14)) * driftAmp;
          const [ix, u, hWarp] = sampleThread(warpThreads, wx);
          const [iy, v, hWeft] = sampleThread(weftThreads, wy);
          const slubW = 0.84 + 0.36 * (0.5 + 0.5 * slubNoise(ix * 1.37, y / (T * 5)));
          const slubF = 0.84 + 0.36 * (0.5 + 0.5 * slubNoise(x / (T * 5) + 41, iy * 1.37));
          const warp = sin(Math.PI * u) * hWarp * slubW;
          const weft = sin(Math.PI * v) * hWeft * slubF;
          const par = (ix + iy) & 1;
          const crest = Math.min(1.18, par ? warp * 0.75 + weft * 0.25 : weft * 0.75 + warp * 0.25);
          const h = (crest * WEAVE_HEIGHT + r() * 0.018) * weaveAmp;
          this.weave[i] = h;
          this.baseH[i] = h;
        }
    }
  }

  /** Seed for the next stroke's randomness; advances the stroke counter. */
  nextStrokeSeed(): number {
    return (this.seed * 7919 + ++this.strokeTotal * 104729) >>> 0;
  }

  /** Strokes measured on this canvas, never rewound, so `mark` values stay unique across reverts. */
  private markEpoch = 0;

  /** Base `mark` value for the next stroke's measurements. */
  nextMarkBase(): number {
    return 4 * ++this.markEpoch;
  }

  /** Pixel index of a canvas coordinate, clamped to the canvas. */
  indexAt(x: number, y: number): number {
    const px = Math.min(this.width - 1, Math.max(0, Math.round(x)));
    const py = Math.min(this.height - 1, Math.max(0, Math.round(y)));
    return py * this.width + px;
  }

  /** Composite every wet pixel in `rect` (default: the whole canvas) into the dry base. */
  dry(rect?: PixelRect): void {
    const { V, baseR, baseH, width } = this;
    const x0 = rect?.x0 ?? 0;
    const y0 = rect?.y0 ?? 0;
    const x1 = rect?.x1 ?? width;
    const y1 = rect?.y1 ?? this.height;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = y * width + x;
        const v = V[i]!;
        if (v <= 0) continue;
        const io = i * NB;
        for (let b = 0; b < NB; b++) baseR[io + b] = Math.max(RMIN, this.bandAt(i, b));
        baseH[i]! += v * HEIGHT_PER_VOLUME;
        V[i] = 0;
      }
  }

  /** Reflectance of band b at pixel i: the wet film over the share of the dry base it covers. */
  bandAt(i: number, b: number): number {
    const o = i * NB + b;
    const under = this.baseR[o]!;
    const v = this.V[i]!;
    if (v <= 0) return under;
    const cover = this.cover[i]!;
    return cover * layer(this.K[o]!, this.S[o]!, v / cover, under) + (1 - cover) * under;
  }

  /** Reflectance at pixel i (wet film over the dry base, no relief lighting) into `out`. */
  reflectanceAt(i: number, out: Float32Array): Float32Array {
    for (let b = 0; b < NB; b++) out[b] = this.bandAt(i, b);
    return out;
  }

  /** Surface height at pixel (x, y), clamped to the canvas: thick paint levels the weave beneath it. */
  surfaceHeight(x: number, y: number): number {
    const { width, height, baseH, weave, V } = this;
    const i = Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x));
    const paint = baseH[i]! - weave[i]! + V[i]! * HEIGHT_PER_VOLUME;
    return weave[i]! * Math.max(0.2, exp(-paint * 2.2)) + paint;
  }

  /** Share of pixels holding more than a trace of wet paint. */
  wetShare(): number {
    let n = 0;
    for (let i = 0; i < this.V.length; i++) if (this.V[i]! > 0.01) n++;
    return n / this.V.length;
  }
}
