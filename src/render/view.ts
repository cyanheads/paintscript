/**
 * @fileoverview Views of a painting and its reference, scaled to fit a maximum side
 * with an optional grid.
 * @module render/view
 */

import { fail, optEnum, options, optNumber, shown } from '../arguments.js';
import type { Canvas, PixelRect } from '../canvas/canvas.js';
import { linearRgbToOklab, oklabToLinearRgb } from '../color/oklab.js';
import { NB } from '../color/spectrum.js';
import { linearToByte } from '../color/srgb.js';
import { pow } from '../math/portable.js';
import type { Reference } from '../reference/reference.js';
import { type RgbImage, SURFACES, type Surface, shadePixel } from './render.js';

/** Every view mode, for validation. */
export const VIEW_MODES = [
  'color',
  'squint',
  'value',
  'relief',
  'wet',
  'reference',
  'difference',
] as const;

/**
 * Reference shows the placed image. Difference shows unlit OKLab distance as linear
 * grayscale (0 black, 1 or more white). Both mark padding with a purple checkerboard.
 */
export type ViewMode = (typeof VIEW_MODES)[number];

/** A canvas rectangle as callers give it: origin and size in canvas px. */
export interface Region {
  h: number;
  w: number;
  x: number;
  y: number;
}

/** What to render. */
export interface ViewOptions {
  /** Canvas px between grid lines, 2–100,000; every fifth line is stronger. Default none. */
  grid?: number;
  /** Longest side of the output image in px, from 16. Default 1024. */
  maxSide?: number;
  mode?: ViewMode;
  /** Default: the whole canvas. Clipped to the canvas. */
  region?: Region;
  /** Default: the painting's surface. Ignored for reference and difference. */
  surface?: Surface;
  /** Whole-number enlargement factor (≥ 1); each canvas pixel draws as a `zoom` × `zoom` block, still capped by `maxSide`. Default 1. */
  zoom?: number;
}

/** A rendered view. Output pixel (u, v) shows canvas pixel (region.x + u / scale, region.y + v / scale). */
export interface View {
  image: RgbImage;
  mode: ViewMode;
  region: Region;
  /** Output px per canvas px (≤ 1 unless `zoom` is above 1). */
  scale: number;
}

/** Clip a region to the canvas; undefined when nothing of it is on the canvas. */
export function clipRegion(c: Canvas, r: Region | undefined): Region | undefined {
  if (!r) return { x: 0, y: 0, w: c.width, h: c.height };
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(c.width, Math.ceil(r.x + r.w));
  const y1 = Math.min(c.height, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : undefined;
}

/** Pixel rectangle to region. */
export function rectToRegion(r: PixelRect): Region {
  return { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 };
}

/** Region to pixel rectangle. */
export function regionToRect(r: Region): PixelRect {
  return { x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h };
}

const VIEW_KEYS = ['grid', 'maxSide', 'mode', 'surface', 'zoom'] as const;

/**
 * Check a view's options other than its region, as a script or a caller gave them.
 * `maxSideLimit` is the largest `maxSide` accepted. Throws `invalid_options` naming `where`.
 */
export function readViewOptions(
  v: unknown,
  where: string,
  maxSideLimit: number,
): Omit<ViewOptions, 'region'> {
  const o = options(v, where, VIEW_KEYS, 'invalid_options');
  const mode = optEnum(o, 'mode', VIEW_MODES, where, 'invalid_options');
  const surface = optEnum(o, 'surface', SURFACES, where, 'invalid_options');
  const maxSide = optNumber(o, 'maxSide', where, 16, maxSideLimit, 'invalid_options');
  // a finer grid than 2 px is a solid tint, and drawing it costs a line per step
  const grid = optNumber(o, 'grid', where, 2, 1e5, 'invalid_options');
  let zoom: number | undefined;
  if (o.zoom != null) {
    if (
      typeof o.zoom !== 'number' ||
      !Number.isInteger(o.zoom) ||
      o.zoom < 1 ||
      o.zoom > maxSideLimit
    )
      fail(
        'invalid_options',
        where,
        `zoom must be a whole number from 1 up (got ${shown(o.zoom)})`,
      );
    zoom = o.zoom;
  }
  return {
    ...(mode && { mode }),
    ...(surface && { surface }),
    ...(maxSide !== undefined && { maxSide: Math.round(maxSide) }),
    ...(grid !== undefined && { grid }),
    ...(zoom !== undefined && { zoom }),
  };
}

/** Validate reference views even when replay or the view limit skips rendering. */
export function checkViewReference(
  mode: ViewMode | undefined,
  ref: Reference | undefined,
  rect: PixelRect,
  where: string,
): void {
  if (mode !== 'reference' && mode !== 'difference') return;
  if (!ref)
    fail(
      'no_reference',
      where,
      `mode "${mode}" needs a reference image. Create the painting with a reference.`,
    );
  ref.overlap(rect, where);
}

/** Render a view from checked options. Reference modes require a reference overlapping the region. */
export function renderView(
  c: Canvas,
  opts: ViewOptions & { surface: Surface },
  ref?: Reference,
): View {
  const mode = opts.mode ?? 'color';
  const { surface } = opts;
  const region = clipRegion(c, opts.region) ?? { x: 0, y: 0, w: c.width, h: c.height };
  checkViewReference(mode, ref, regionToRect(region), 'view()');
  const maxSide = opts.maxSide ?? 1024;
  const zoom = opts.zoom ?? 1;
  const long = Math.max(region.w, region.h);
  const scale =
    zoom > 1 && maxSide >= long
      ? Math.min(zoom, Math.floor(maxSide / long))
      : Math.min(1, maxSide / long);
  const ow = Math.max(1, Math.round(region.w * scale));
  const oh = Math.max(1, Math.round(region.h * scale));
  const rgb = new Uint8Array(ow * oh * 3);
  const px = new Float64Array(3);
  const spectrum = new Float32Array(NB);
  const lin = new Float64Array(ow * oh * 3);
  const sampleAt = (x: number, y: number) => {
    if (mode === 'reference' || mode === 'difference') {
      if (mode === 'reference') {
        if (ref!.readPixel(x, y, px)) return;
      } else {
        const d = ref!.distanceAt(c, x, y, spectrum);
        if (d !== null) {
          px.fill(Math.min(1, d));
          return;
        }
      }
      const tint = ((x >> 3) ^ (y >> 3)) & 1 ? 0.25 : 0.12;
      px[0] = tint;
      px[1] = tint * 0.5;
      px[2] = tint * 1.5;
    } else if (mode === 'wet') {
      const v = c.V[y * c.width + x]!;
      const t = pow(Math.min(1, v / 0.6), 0.7);
      px[0] = 0.02 + 0.1 * t;
      px[1] = 0.02 + 0.55 * t;
      px[2] = 0.03 + 0.85 * t;
    } else shadePixel(c, x, y, mode === 'relief' ? 'relief' : 'color', surface, px);
  };
  if (scale > 1) {
    // exact scale × scale blocks per canvas pixel, no interpolation
    for (let ry = 0; ry < region.h; ry++)
      for (let rx = 0; rx < region.w; rx++) {
        sampleAt(region.x + rx, region.y + ry);
        for (let dy = 0; dy < scale; dy++) {
          const row = ((ry * scale + dy) * ow + rx * scale) * 3;
          for (let dx = 0; dx < scale; dx++) {
            const o = row + dx * 3;
            lin[o] = px[0]!;
            lin[o + 1] = px[1]!;
            lin[o + 2] = px[2]!;
          }
        }
      }
  } else {
    const fx = region.w / ow;
    const fy = region.h / oh;
    // samples per output pixel per axis: enough to average the footprint, capped for speed
    const n = Math.min(4, Math.max(1, Math.ceil(Math.max(fx, fy))));
    for (let oy = 0; oy < oh; oy++)
      for (let ox = 0; ox < ow; ox++) {
        let ar = 0;
        let ag = 0;
        let ab = 0;
        for (let sy = 0; sy < n; sy++)
          for (let sx = 0; sx < n; sx++) {
            const x = Math.min(c.width - 1, region.x + Math.floor((ox + (sx + 0.5) / n) * fx));
            const y = Math.min(c.height - 1, region.y + Math.floor((oy + (sy + 0.5) / n) * fy));
            sampleAt(x, y);
            ar += px[0]!;
            ag += px[1]!;
            ab += px[2]!;
          }
        const o = (oy * ow + ox) * 3;
        lin[o] = ar / (n * n);
        lin[o + 1] = ag / (n * n);
        lin[o + 2] = ab / (n * n);
      }
  }
  if (mode === 'squint') squint(lin, ow, oh);
  for (let p = 0; p < ow * oh; p++) {
    let r = lin[p * 3]!;
    let g = lin[p * 3 + 1]!;
    let b = lin[p * 3 + 2]!;
    if (mode === 'value' || mode === 'squint') {
      // keep lightness only (squint keeps a trace of hue so masses still read)
      const [L, A, B] = linearRgbToOklab(Math.max(0, r), Math.max(0, g), Math.max(0, b));
      const keep = mode === 'squint' ? 0.35 : 0;
      [r, g, b] = oklabToLinearRgb(L, A * keep, B * keep);
    }
    rgb[p * 3] = linearToByte(r);
    rgb[p * 3 + 1] = linearToByte(g);
    rgb[p * 3 + 2] = linearToByte(b);
  }
  if (opts.grid !== undefined) drawGrid(rgb, ow, oh, region, scale, opts.grid);
  return { image: { width: ow, height: oh, rgb }, mode, region, scale };
}

/** Blur linear RGB in place by a radius of about 1.2% of the image's long side (three box passes). */
function squint(lin: Float64Array, w: number, h: number) {
  const r = Math.max(1, Math.round(Math.max(w, h) * 0.012));
  const tmp = new Float64Array(lin.length);
  for (let pass = 0; pass < 3; pass++)
    for (let ch = 0; ch < 3; ch++) {
      boxBlur(lin.subarray(ch), tmp.subarray(ch), h, w, r, 3, 3 * w);
      boxBlur(tmp.subarray(ch), lin.subarray(ch), w, h, r, 3 * w, 3);
    }
}

/**
 * One box-blur pass of radius r along one axis: `n` lines of `len` samples, a line
 * starting every `lineStep` and its samples `step` apart. Edges average what they reach.
 */
export function boxBlur(
  src: Float32Array | Float64Array,
  dst: Float32Array | Float64Array,
  n: number,
  len: number,
  r: number,
  step: number,
  lineStep: number,
): void {
  for (let line = 0; line < n; line++) {
    const o = line * lineStep;
    let acc = 0;
    let cnt = 0;
    for (let k = 0; k < Math.min(len, r); k++) {
      acc += src[o + k * step]!;
      cnt++;
    }
    for (let k = 0; k < len; k++) {
      if (k + r < len) {
        acc += src[o + (k + r) * step]!;
        cnt++;
      }
      if (k - r - 1 >= 0) {
        acc -= src[o + (k - r - 1) * step]!;
        cnt--;
      }
      dst[o + k * step] = acc / cnt;
    }
  }
}

/** Draw grid lines every `step` canvas px (every fifth stronger), blended to read on light and dark. */
function drawGrid(
  rgb: Uint8Array,
  w: number,
  h: number,
  region: Region,
  scale: number,
  step: number,
) {
  const line = (o: number, strong: boolean) => {
    const a = strong ? 0.55 : 0.3;
    for (let k = 0; k < 3; k++) {
      const v = rgb[o + k]!;
      const target = v > 110 ? 0 : 255;
      rgb[o + k] = Math.round(v + (target - v) * a);
    }
  };
  // count lines, not px: a fractional step's multiples drift off a whole number of steps
  for (let n = Math.ceil(region.x / step); n * step < region.x + region.w; n++) {
    const ox = Math.round((n * step - region.x) * scale);
    if (ox < 0 || ox >= w) continue;
    for (let oy = 0; oy < h; oy++) line((oy * w + ox) * 3, n % 5 === 0);
  }
  for (let n = Math.ceil(region.y / step); n * step < region.y + region.h; n++) {
    const oy = Math.round((n * step - region.y) * scale);
    if (oy < 0 || oy >= h) continue;
    for (let ox = 0; ox < w; ox++) line((oy * w + ox) * 3, n % 5 === 0);
  }
}
