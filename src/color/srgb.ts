/**
 * @fileoverview sRGB transfer functions between encoded (0–1) and linear light (0–1).
 * @module color/srgb
 */

import { pow } from '../math/portable.js';

/** Encoded sRGB channel (0–1) to linear light. */
export function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}

/** Linear light channel (0–1) to encoded sRGB (0–1). Values outside 0–1 pass through the curve unclamped. */
export function toSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055;
}

/** Linear light where each 8-bit value from 1 to 255 begins, the point at which the encoded channel rounds up to it. */
const BYTE_STARTS = Float64Array.from({ length: 255 }, (_, i) => toLinear((i + 0.5) / 255));

/** The 8-bit value at linear light (i / 1024)², in steps too short for two values to begin inside one. */
const BYTE_AT = Uint8Array.from(
  { length: 1025 },
  (_, i) => BYTE_STARTS.filter((start) => start <= (i / 1024) * (i / 1024)).length,
);

/**
 * Linear light channel to an 8-bit encoded value, clamped to 0–255: `toSrgb` rounded to a
 * byte, read from a table because a render asks three times per pixel.
 */
export function linearToByte(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 255;
  const byte = BYTE_AT[Math.floor(Math.sqrt(c) * 1024)]!;
  return c >= BYTE_STARTS[byte]! ? byte + 1 : byte;
}
