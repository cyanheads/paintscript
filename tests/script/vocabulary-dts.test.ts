import { describe, expect, it } from 'vitest';
import { layStroke } from '../../src/brush/lay-stroke.js';
import { Canvas } from '../../src/canvas/canvas.js';
import { toSpectrum } from '../../src/color/color.js';
import { NB, spectrumToLinearRgb } from '../../src/color/spectrum.js';
import { PRELUDE } from '../../src/script/prelude.js';
import { VOCABULARY_DTS } from '../../src/script/vocabulary-dts.js';

describe('VOCABULARY_DTS', () => {
  it('declares every global the prelude defines, and nothing it does not', () => {
    // stubs and aliases the declarations mention in prose rather than declare
    const undeclared = new Set(['console', 'Date']);
    const defined = [...PRELUDE.matchAll(/define\('(\w+)'/g)]
      .map((m) => m[1]!)
      .filter((n) => !undeclared.has(n));
    const declared = [...VOCABULARY_DTS.matchAll(/^declare (?:function|const) (\w+)/gm)].map(
      (m) => m[1]!,
    );
    expect(new Set(declared)).toEqual(new Set(defined));
  });

  it.each(['round', 'soft', 'filbert'] as const)(
    'states the share of its width a %s brush covers at each pressure',
    (type) => {
      const width = 60;
      const ground = toSpectrum('#f0f0f0');
      const ink = toSpectrum('#141414');
      const green = (R: Float32Array) => spectrumToLinearRgb(R)[1];
      const halfway = (green(ground) + green(ink)) / 2;
      const seeds = Array.from({ length: 12 }, (_, i) => i + 1);
      /** Rows the paint takes more than halfway to its color, as a % of the width, over a dozen strokes. */
      const covered = (pressure: number) => {
        let rows = 0;
        for (const seed of seeds) {
          const c = new Canvas(200, 100, ground, seed, 'smooth');
          layStroke(c, {
            path: [
              [20, 50],
              [180, 50],
            ],
            brush: { type, width },
            color: ink,
            load: 1,
            pressure,
          });
          for (let y = 0; y < 100; y++)
            if (green(c.reflectanceAt(y * 200 + 100, new Float32Array(NB))) < halfway) rows++;
        }
        return (100 * rows) / (seeds.length * width);
      };
      const row = (label: string) =>
        new RegExp(`\\* +${label} +([\\d. ]+)`)
          .exec(VOCABULARY_DTS)![1]!
          .trim()
          .split(/ +/)
          .map(Number);
      const stated = row(type);
      const pressures = row('pressure');
      expect(pressures).toHaveLength(6);
      expect(stated).toHaveLength(6);
      for (const [i, pressure] of pressures.entries())
        expect(Math.abs(covered(pressure) - stated[i]!)).toBeLessThanOrEqual(3);
    },
  );
});
