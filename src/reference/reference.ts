/**
 * @fileoverview A reference image placed on the canvas: resampled once to canvas
 * resolution, sampled bilinearly, read for the direction edges run (Sobel on blurred
 * OKLab lightness), and compared with the painting's color cell by cell in OKLab.
 * @module reference/reference
 */

import { fail } from '../arguments.js';
import type { Canvas, PixelRect } from '../canvas/canvas.js';
import { linearRgbToOklab, oklabDistance } from '../color/oklab.js';
import { NB, spectrumToLinearRgb } from '../color/spectrum.js';
import { toLinear } from '../color/srgb.js';
import { atan2, length2D } from '../math/portable.js';
import type { RgbImage } from '../render/render.js';
import { boxBlur, type Region, rectToRegion } from '../render/view.js';

/** How the image is placed: fill the canvas and crop, fit inside it, or stretch to it. */
export type ReferenceFit = 'cover' | 'contain' | 'stretch';

/** Every fit, for validation. */
export const REFERENCE_FITS: readonly ReferenceFit[] = ['cover', 'contain', 'stretch'];

/** Which way an edge runs at a point, and how sharp it is. */
export interface ReferenceEdge {
  /** Direction the edge runs along (the contour, not across it), radians in (-π/2, π/2]. */
  angle: number;
  /** Lightness change across the edge, OKLab L per canvas px. */
  strength: number;
}

/** One cell of a comparison. */
export interface DiffCell extends Region {
  /** Mean OKLab distance from the reference over the cell. */
  distance: number;
}

/** How far the painting's color is from the reference over a region. */
export interface DiffResult {
  /** Cell side in canvas px. */
  cell: number;
  /** Mean OKLab distance over the region. */
  mean: number;
  region: Region;
  /** Canvas pixels compared, starting at the top left of the overlap and stepping by `stride` on each axis. */
  samples: number;
  stride: number;
  /** The cells farthest from the reference, worst first (at most 5). */
  worst: DiffCell[];
}

/** Most samples a comparison takes; larger regions are sampled on a stride. */
const MAX_DIFF_SAMPLES = 250_000;
const BYTE_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));

/** A reference image resampled onto one canvas. */
export class Reference {
  /** Where the image lands, in canvas px; extends past the canvas under `cover`. */
  readonly placement: Region;
  private readonly width: number;
  private readonly height: number;
  /** Canvas pixels whose centers fall inside the placed image. Padding never enters the blur. */
  private readonly bounds: PixelRect;
  /** Linear RGB packed within `bounds`. */
  private readonly lin: Float32Array;
  private gradient?: { gx: Float32Array; gy: Float32Array };

  constructor(image: RgbImage, width: number, height: number, fit: ReferenceFit) {
    this.width = width;
    this.height = height;
    this.placement = place(image.width, image.height, width, height, fit);
    const { x: px, y: py, w: pw, h: ph } = this.placement;
    const iw = image.width;
    const ih = image.height;
    const x0 = Math.max(0, Math.ceil(px - 0.5));
    const y0 = Math.max(0, Math.ceil(py - 0.5));
    const x1 = Math.min(width, Math.ceil(px + pw - 0.5));
    const y1 = Math.min(height, Math.ceil(py + ph - 0.5));
    this.bounds = { x0, y0, x1, y1 };
    this.lin = new Float32Array((x1 - x0) * (y1 - y0) * 3);
    // samples per canvas pixel per axis: enough to average a downscaled footprint
    const nx = Math.min(4, Math.max(1, Math.ceil(iw / pw)));
    const ny = Math.min(4, Math.max(1, Math.ceil(ih / ph)));
    const px3 = new Float64Array(3);
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = (y - y0) * (x1 - x0) + x - x0;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let sy = 0; sy < ny; sy++)
          for (let sx = 0; sx < nx; sx++) {
            const u = ((x + (sx + 0.5) / nx - px) / pw) * iw - 0.5;
            const v = ((y + (sy + 0.5) / ny - py) / ph) * ih - 0.5;
            bilinear(image, u, v, px3);
            r += px3[0]!;
            g += px3[1]!;
            b += px3[2]!;
          }
        const n = nx * ny;
        this.lin[i * 3] = r / n;
        this.lin[i * 3 + 1] = g / n;
        this.lin[i * 3 + 2] = b / n;
      }
  }

  /** The part of a canvas rectangle covered by reference pixels. Throws `invalid_region` in padding. */
  overlap(rect: PixelRect, where: string): PixelRect {
    const x0 = Math.max(rect.x0, this.bounds.x0);
    const y0 = Math.max(rect.y0, this.bounds.y0);
    const x1 = Math.min(rect.x1, this.bounds.x1);
    const y1 = Math.min(rect.y1, this.bounds.y1);
    if (x0 >= x1 || y0 >= y1)
      fail(
        'invalid_region',
        where,
        'region has no reference pixels. Choose a region overlapping the reference image.',
      );
    return { x0, y0, x1, y1 };
  }

  private index(x: number, y: number): number {
    const { x0, y0, x1, y1 } = this.bounds;
    if (x < x0 || x >= x1 || y < y0 || y >= y1) return -1;
    return (y - y0) * (x1 - x0) + x - x0;
  }

  /** Copy one whole canvas pixel in linear RGB. Returns false for padding. */
  readPixel(x: number, y: number, out: Float64Array): boolean {
    const i = this.index(x, y);
    if (i < 0) return false;
    for (let k = 0; k < 3; k++) out[k] = this.lin[i * 3 + k]!;
    return true;
  }

  /** Linear RGB at canvas point (x, y), bilinear between pixels; null where the image doesn't reach. Clamped to the canvas. */
  at(x: number, y: number): [number, number, number] | null {
    const { width: W, height: H, lin } = this;
    const cx = Math.min(W - 1, Math.max(0, x));
    const cy = Math.min(H - 1, Math.max(0, y));
    if (this.index(Math.round(cx), Math.round(cy)) < 0) return null;
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const x1 = Math.min(W - 1, x0 + 1);
    const y1 = Math.min(H - 1, y0 + 1);
    const ax = cx - x0;
    const ay = cy - y0;
    const out: [number, number, number] = [0, 0, 0];
    let wsum = 0;
    for (const [px, py, wt] of [
      [x0, y0, (1 - ax) * (1 - ay)],
      [x1, y0, ax * (1 - ay)],
      [x0, y1, (1 - ax) * ay],
      [x1, y1, ax * ay],
    ] as const) {
      const j = this.index(px, py);
      if (j < 0 || wt === 0) continue;
      out[0] += lin[j * 3]! * wt;
      out[1] += lin[j * 3 + 1]! * wt;
      out[2] += lin[j * 3 + 2]! * wt;
      wsum += wt;
    }
    return [out[0] / wsum, out[1] / wsum, out[2] / wsum];
  }

  /** Edge direction and strength at the nearest pixel; null where the image doesn't reach. Clamped to the canvas. */
  edge(x: number, y: number): ReferenceEdge | null {
    const j = this.index(
      Math.min(this.width - 1, Math.max(0, Math.round(x))),
      Math.min(this.height - 1, Math.max(0, Math.round(y))),
    );
    if (j < 0) return null;
    const { x0, y0, x1, y1 } = this.bounds;
    this.gradient ??= gradientOf(this.lightness(), x1 - x0, y1 - y0);
    const gx = this.gradient.gx[j]!;
    const gy = this.gradient.gy[j]!;
    // the contour runs perpendicular to the gradient; fold into (-π/2, π/2]
    let angle = atan2(gy, gx) + Math.PI / 2;
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle <= -Math.PI / 2) angle += Math.PI;
    return { angle, strength: length2D(gx, gy) };
  }

  /** Unlit OKLab distance at one canvas pixel, or null in padding. Reuses `R` for the paint spectrum. */
  distanceAt(canvas: Canvas, x: number, y: number, R: Float32Array): number | null {
    const i = this.index(x, y);
    if (i < 0) return null;
    const [r, g, b] = spectrumToLinearRgb(canvas.reflectanceAt(y * this.width + x, R));
    return oklabDistance(
      linearRgbToOklab(clamp01(r), clamp01(g), clamp01(b)),
      linearRgbToOklab(this.lin[i * 3]!, this.lin[i * 3 + 1]!, this.lin[i * 3 + 2]!),
    );
  }

  /** Compare the painting's unlit color with the reference over `rect` in cells of `cell` px. */
  diff(canvas: Canvas, rect: PixelRect, cell: number): DiffResult {
    const { x0, y0, x1, y1 } = this.overlap(rect, 'diff()');
    const w = x1 - x0;
    const h = y1 - y0;
    // The area gives a lower bound. A partial row or column can still put us over.
    let stride = Math.ceil(Math.sqrt((w * h) / MAX_DIFF_SAMPLES));
    while (Math.ceil(w / stride) * Math.ceil(h / stride) > MAX_DIFF_SAMPLES) stride++;
    const cols = Math.ceil((rect.x1 - rect.x0) / cell);
    const rows = Math.ceil((rect.y1 - rect.y0) / cell);
    const sum = new Float64Array(cols * rows);
    const cnt = new Uint32Array(cols * rows);
    const R = new Float32Array(NB);
    let total = 0;
    let samples = 0;
    for (let y = y0; y < y1; y += stride)
      for (let x = x0; x < x1; x += stride) {
        const d = this.distanceAt(canvas, x, y, R)!;
        const c = Math.floor((y - rect.y0) / cell) * cols + Math.floor((x - rect.x0) / cell);
        sum[c]! += d;
        cnt[c]!++;
        total += d;
        samples++;
      }
    const worst: DiffCell[] = [];
    for (let c = 0; c < cols * rows; c++) {
      if (!cnt[c]) continue;
      const distance = sum[c]! / cnt[c]!;
      if (worst.length === 5 && distance <= worst[4]!.distance) continue;
      const x = rect.x0 + (c % cols) * cell;
      const y = rect.y0 + Math.floor(c / cols) * cell;
      worst.push({
        x,
        y,
        w: Math.min(cell, rect.x1 - x),
        h: Math.min(cell, rect.y1 - y),
        distance,
      });
      worst.sort((a, b) => b.distance - a.distance);
      if (worst.length > 5) worst.pop();
    }
    return {
      region: rectToRegion(rect),
      mean: total / samples,
      cell,
      stride,
      samples,
      worst,
    };
  }

  /** OKLab lightness of the covered pixels only. */
  private lightness(): Float32Array {
    const { lin } = this;
    const L = new Float32Array(lin.length / 3);
    for (let i = 0; i < L.length; i++)
      L[i] = linearRgbToOklab(lin[i * 3]!, lin[i * 3 + 1]!, lin[i * 3 + 2]!)[0];
    return L;
  }
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** The image's rectangle on the canvas for a fit. */
function place(iw: number, ih: number, W: number, H: number, fit: ReferenceFit): Region {
  if (fit === 'stretch') return { x: 0, y: 0, w: W, h: H };
  const s = fit === 'cover' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
  const w = iw * s;
  const h = ih * s;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/** Bilinear sample of an 8-bit image at image coordinates (u, v), in linear RGB, edges clamped. */
function bilinear(img: RgbImage, u: number, v: number, out: Float64Array) {
  const { width: w, height: h, rgb } = img;
  const cu = Math.min(w - 1, Math.max(0, u));
  const cv = Math.min(h - 1, Math.max(0, v));
  const x0 = Math.floor(cu);
  const y0 = Math.floor(cv);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const ax = cu - x0;
  const ay = cv - y0;
  const a = (y0 * w + x0) * 3;
  const b = (y0 * w + x1) * 3;
  const c = (y1 * w + x0) * 3;
  const d = (y1 * w + x1) * 3;
  for (let k = 0; k < 3; k++)
    out[k] =
      (BYTE_TO_LINEAR[rgb[a + k]!]! * (1 - ax) + BYTE_TO_LINEAR[rgb[b + k]!]! * ax) * (1 - ay) +
      (BYTE_TO_LINEAR[rgb[c + k]!]! * (1 - ax) + BYTE_TO_LINEAR[rgb[d + k]!]! * ax) * ay;
}

/** Blur the lightness buffer in place by about 2 px, then take its Sobel gradient, edges clamped. */
function gradientOf(blurred: Float32Array, W: number, H: number) {
  const tmp = new Float32Array(blurred.length);
  const r = 2;
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(blurred, tmp, H, W, r, 1, W);
    boxBlur(tmp, blurred, W, H, r, W, 1);
  }
  const gx = new Float32Array(blurred.length);
  const gy = new Float32Array(blurred.length);
  const at = (x: number, y: number) =>
    blurred[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]!;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      // Sobel weights sum to 8 across a 2 px baseline, so /8 gives a per-px derivative
      gx[i] =
        (at(x + 1, y - 1) +
          2 * at(x + 1, y) +
          at(x + 1, y + 1) -
          at(x - 1, y - 1) -
          2 * at(x - 1, y) -
          at(x - 1, y + 1)) /
        8;
      gy[i] =
        (at(x - 1, y + 1) +
          2 * at(x, y + 1) +
          at(x + 1, y + 1) -
          at(x - 1, y - 1) -
          2 * at(x, y - 1) -
          at(x + 1, y - 1)) /
        8;
    }
  return { gx, gy };
}
