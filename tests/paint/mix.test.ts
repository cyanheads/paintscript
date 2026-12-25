import { describe, expect, it } from 'vitest';
import { describeSpectrum, toSpectrum } from '../../src/color/color.js';
import { mixSpectra } from '../../src/paint/mix.js';

const mix = (...parts: [string, number][]) =>
  describeSpectrum(mixSpectra(parts.map(([h, p]) => [toSpectrum(h), p] as const)));

describe('mixSpectra', () => {
  it('mixes ultramarine and cadmium yellow to a green, as pigments do', () => {
    const { oklab, rgb } = mix(['#1f2a8c', 1], ['#f2c200', 1]);
    expect(oklab.a).toBeLessThan(-0.03);
    expect(rgb.g).toBeGreaterThan(rgb.r);
    expect(rgb.g).toBeGreaterThan(rgb.b);
  });

  it('mixes black and white 1:1 to a mid grey, not near-black', () => {
    const { oklab } = mix(['#111111', 1], ['#ffffff', 1]);
    expect(oklab.l).toBeGreaterThan(0.4);
    expect(oklab.l).toBeLessThan(0.75);
    expect(Math.hypot(oklab.a, oklab.b)).toBeLessThan(0.02);
  });

  it('mixes burnt sienna and ultramarine from warm brown through grey to blue-grey, never green', () => {
    const at = (ultramarine: number) =>
      mix(['#7a3c1e', 1], ['#26338f', ultramarine], ['#f9f5ea', 0.9]).oklab;
    const warm = at(0.5);
    expect(warm.a).toBeGreaterThan(0);
    expect(warm.b).toBeGreaterThan(0.02);
    const grey = at(1);
    expect(Math.hypot(grey.a, grey.b)).toBeLessThan(0.015);
    const cool = at(3);
    expect(cool.b).toBeLessThan(-0.02);
    for (let ultramarine = 0.5; ultramarine <= 3; ultramarine += 0.25)
      expect(at(ultramarine).a).toBeGreaterThan(-0.012);
  });

  it('leans red and blue pigments toward violet', () => {
    for (const red of ['#d8261c', '#7d1426']) {
      const { oklab } = mix([red, 1], ['#26338f', 1], ['#f9f5ea', 2]);
      expect(oklab.a).toBeGreaterThan(0.03);
      expect(oklab.b).toBeLessThan(0);
    }
  });

  it('weights by parts: more white is lighter', () => {
    const l1 = mix(['#1f2a8c', 1], ['#ffffff', 1]).oklab.l;
    const l3 = mix(['#1f2a8c', 1], ['#ffffff', 3]).oklab.l;
    expect(l3).toBeGreaterThan(l1);
  });
});
