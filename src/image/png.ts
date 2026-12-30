/**
 * @fileoverview PNG encode (8-bit RGB) and decode (every color type and bit depth,
 * non-interlaced) with node:zlib and no other dependency.
 * @module image/png
 */

import { deflateSync, inflateSync } from 'node:zlib';
import { PaintscriptError } from '../errors.js';
import type { RgbImage } from '../render/render.js';

const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
/**
 * Most pixels `decodePng` reads: 8192 × 8192, four times the largest canvas. A PNG's
 * header, not its file size, sets how much memory decoding takes.
 */
const MAX_PIXELS = 8192 * 8192;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Encode an 8-bit RGB image as PNG bytes. Throws `invalid_image` if the image dimensions or buffer do not match. */
export function encodePng(image: RgbImage): Uint8Array {
  if (
    image == null ||
    typeof image !== 'object' ||
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width < 1 ||
    image.height < 1 ||
    !(image.rgb instanceof Uint8Array) ||
    image.rgb.length !== image.width * image.height * 3
  )
    throw new PaintscriptError(
      'invalid_image',
      'encodePng() expects { width, height, rgb } with positive integer dimensions and rgb a Uint8Array of width × height × 3 bytes.',
    );
  const { width: w, height: h, rgb } = image;
  const stride = w * 3 + 1;
  const raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * stride + 1);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

/** Samples per pixel and the bit depths PNG allows, by the header's color type. */
const COLOR_TYPES = new Map<number, { channels: number; depths: readonly number[] }>([
  [0, { channels: 1, depths: [1, 2, 4, 8, 16] }], // gray
  [2, { channels: 3, depths: [8, 16] }], // RGB
  [3, { channels: 1, depths: [1, 2, 4, 8] }], // palette
  [4, { channels: 2, depths: [8, 16] }], // gray + alpha
  [6, { channels: 4, depths: [8, 16] }], // RGBA
]);

function invalidImage(why: string): PaintscriptError {
  return new PaintscriptError('invalid_image', `Not a readable PNG: ${why}.`);
}

/**
 * Decode PNG bytes to 8-bit RGB. Transparency, whether an alpha channel, palette alpha, or
 * one color marked transparent, is composited over white. Throws `invalid_image` for a file
 * it cannot read, an interlaced one, or one larger than 8192 × 8192 px.
 */
export function decodePng(bytes: Uint8Array): RgbImage {
  if (bytes.length < 8 || SIGNATURE.some((b, i) => bytes[i] !== b))
    throw invalidImage('missing PNG signature');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  for (let o = 8; o + 8 <= bytes.length; ) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
    const data = bytes.subarray(o + 8, o + 8 + len);
    if (data.length !== len) throw invalidImage(`truncated ${type} chunk`);
    if (type === 'IHDR') {
      if (len !== 13) throw invalidImage('malformed IHDR chunk');
      width = dv.getUint32(o + 8);
      height = dv.getUint32(o + 12);
      depth = data[8]!;
      colorType = data[9]!;
      if (data[10] !== 0 || data[11] !== 0)
        throw invalidImage('unsupported compression or filter method');
      if (data[12] !== 0)
        throw invalidImage('interlaced PNGs are not supported; save it without interlacing');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  const format = COLOR_TYPES.get(colorType);
  if (width === 0 || height === 0 || !format) throw invalidImage('unsupported header');
  const { channels, depths } = format;
  if (!depths.includes(depth))
    throw invalidImage(`bit depth ${depth} is not valid with color type ${colorType}`);
  if (colorType === 3 && !palette) throw invalidImage('palette image without a PLTE chunk');
  if (width * height > MAX_PIXELS)
    throw invalidImage(
      `it is ${width}×${height} px, and at most ${MAX_PIXELS} px (8192 × 8192) are read; scale it down`,
    );
  const top = (1 << depth) - 1;
  /** The one gray or RGB color drawn as transparent, at the file's depth. */
  let clear: number[] | undefined;
  if (trns && (colorType === 0 || colorType === 2)) {
    if (trns.length !== channels * 2) throw invalidImage('malformed tRNS chunk');
    const key = trns;
    clear = Array.from(
      { length: channels },
      (_, ch) => ((key[ch * 2]! << 8) | key[ch * 2 + 1]!) & top,
    );
  }
  // row filters work on whole bytes, at least one back
  const bpp = Math.max(1, (channels * depth) / 8);
  const stride = Math.ceil((width * channels * depth) / 8);
  let raw: Uint8Array;
  try {
    // never inflate past what the header describes
    raw = inflateSync(concat(idat), { maxOutputLength: (stride + 1) * height });
  } catch (cause) {
    throw new PaintscriptError('invalid_image', 'Not a readable PNG: corrupt image data.', {
      cause,
    });
  }
  if (raw.length < (stride + 1) * height)
    throw invalidImage('image data shorter than its header says');
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const rgb = new Uint8Array(width * height * 3);
  /** Sample `n` of the current row, at the file's depth. */
  const sample = (n: number) => {
    if (depth === 8) return cur[n]!;
    if (depth === 16) return (cur[n * 2]! << 8) | cur[n * 2 + 1]!;
    const bit = n * depth;
    return (cur[bit >> 3]! >> (8 - depth - (bit & 7))) & top;
  };
  const toByte = (v: number) => (depth === 16 ? v >> 8 : (v * 255) / top);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp]! : 0;
      const b = prev[x]!;
      const c = x >= bpp ? prev[x - bpp]! : 0;
      const v = line[x]!;
      let p: number;
      if (filter === 0) p = v;
      else if (filter === 1) p = v + a;
      else if (filter === 2) p = v + b;
      else if (filter === 3) p = v + ((a + b) >> 1);
      else if (filter === 4) {
        const e = a + b - c;
        const pa = Math.abs(e - a);
        const pb = Math.abs(e - b);
        const pc = Math.abs(e - c);
        p = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw invalidImage(`unknown row filter ${filter}`);
      cur[x] = p & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const n = x * channels;
      let r: number;
      let g: number;
      let b: number;
      let alpha = 255;
      if (colorType === 3) {
        const idx = sample(n);
        r = palette![idx * 3] ?? 0;
        g = palette![idx * 3 + 1] ?? 0;
        b = palette![idx * 3 + 2] ?? 0;
        alpha = trns?.[idx] ?? 255;
      } else {
        r = toByte(sample(n));
        g = channels < 3 ? r : toByte(sample(n + 1));
        b = channels < 3 ? r : toByte(sample(n + 2));
        if (colorType >= 4) alpha = toByte(sample(n + channels - 1));
        else if (clear?.every((v, ch) => sample(n + ch) === v)) alpha = 0;
      }
      const o = (y * width + x) * 3;
      const t = alpha / 255;
      rgb[o] = Math.round(r * t + 255 * (1 - t));
      rgb[o + 1] = Math.round(g * t + 255 * (1 - t));
      rgb[o + 2] = Math.round(b * t + 255 * (1 - t));
    }
    prev.set(cur);
  }
  return { width, height, rgb };
}
