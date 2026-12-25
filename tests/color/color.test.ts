import { describe, expect, it } from 'vitest';
import { describeSpectrum, toSpectrum } from '../../src/color/color.js';
import { linearToByte, toSrgb } from '../../src/color/srgb.js';
import { PaintscriptError } from '../../src/errors.js';

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const maxStep = (a: string, b: string) =>
  Math.max(...channels(a).map((c, i) => Math.abs(c - channels(b)[i]!)));

describe('toSpectrum', () => {
  it('reads every accepted form of the same color alike', () => {
    const hex = describeSpectrum(toSpectrum('#336699')).hex;
    expect(describeSpectrum(toSpectrum('#369')).hex).toBe(hex);
    expect(describeSpectrum(toSpectrum({ r: 0x33 / 255, g: 0x66 / 255, b: 0x99 / 255 })).hex).toBe(
      hex,
    );
    const { oklab } = describeSpectrum(toSpectrum('#336699'));
    expect(maxStep(hex, describeSpectrum(toSpectrum(oklab)).hex)).toBeLessThanOrEqual(1);
  });

  it('round-trips sRGB through the spectrum within a few 8-bit steps', () => {
    for (const hex of ['#336699', '#e92621', '#f2c200', '#1f2a8c', '#808080', '#b9946b']) {
      expect(maxStep(hex, describeSpectrum(toSpectrum(hex)).hex)).toBeLessThanOrEqual(4);
    }
  });

  it('brings back every corner of sRGB and a 9-level grid between them within 15 steps', () => {
    const byte = (v: number) => Math.round(v).toString(16).padStart(2, '0');
    const drift = (r: number, g: number, b: number) => {
      const hex = `#${byte(r)}${byte(g)}${byte(b)}`;
      return maxStep(hex, describeSpectrum(toSpectrum(hex)).hex);
    };
    const levels = Array.from({ length: 9 }, (_, i) => (i * 255) / 8);
    for (const r of levels)
      for (const g of levels)
        for (const b of levels) expect(drift(r, g, b)).toBeLessThanOrEqual(15);
    // black stops at the reflectance floor
    for (const grey of levels.slice(1)) expect(drift(grey, grey, grey)).toBeLessThanOrEqual(1);
  });

  it('passes a returned color through exactly by its bands', () => {
    const c = describeSpectrum(toSpectrum('#e92621'));
    expect(Array.from(toSpectrum(c))).toEqual(c.bands);
  });

  it('rejects what is not a color with invalid_color', () => {
    for (const bad of [
      'red',
      '#12345',
      { r: 1, g: 0 },
      { r: 220, g: 120, b: 40 },
      { r: -0.1, g: 0.5, b: 0.5 },
      { r: 0.5, g: 0.2, b: 0.1, a: 0.3 },
      { l: 80, a: 10, b: 20 },
      { l: 0.5, a: 0, b: 0, extra: 1 },
      { bands: [1, 2] },
      { bands: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], extra: 1 },
      42,
      null,
    ]) {
      expect(() => toSpectrum(bad)).toThrow(PaintscriptError);
      try {
        toSpectrum(bad);
      } catch (e) {
        expect((e as PaintscriptError).code).toBe('invalid_color');
      }
    }
  });

  it('accepts RGB and OKLab channels within float slack of their bounds', () => {
    expect(describeSpectrum(toSpectrum({ r: -1e-12, g: 1 + 1e-12, b: 0.5 })).hex).toMatch(
      /^#[0-9a-f]{6}$/,
    );
    expect(describeSpectrum(toSpectrum({ l: 1 + 1e-12, a: 0, b: 0 })).hex).toMatch(
      /^#[0-9a-f]{6}$/,
    );
  });
});

describe('linearToByte', () => {
  it('rounds the encoded channel to a byte and clamps what falls outside', () => {
    for (let i = 0; i <= 100_000; i++) {
      const c = i / 100_000;
      if (linearToByte(c) !== Math.round(toSrgb(c) * 255)) expect.fail(`${c} → ${linearToByte(c)}`);
    }
    expect([-0.1, 0, 1, 1.4].map(linearToByte)).toEqual([0, 0, 255, 255]);
  });
});
