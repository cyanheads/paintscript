import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { atan2, cos, exp, length2D, log, pow, powInt, sin } from '../../src/math/portable.js';

const steps = (from: number, to: number, n = 2000) =>
  Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);

describe('portable math', () => {
  it('agrees with the built-ins to 14 digits', () => {
    const within = (actual: number, expected: number, scale = Math.abs(expected)) =>
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1e-14 * scale);
    for (const x of steps(-690, 20)) within(exp(x), Math.exp(x));
    for (const x of steps(1e-6, 40)) within(log(x), Math.log(x), Math.max(1, Math.log(x)));
    for (const x of steps(1e-6, 1.3)) {
      within(pow(x, 2.4), x ** 2.4);
      within(pow(x, 1 / 3), Math.cbrt(x));
      within(powInt(x, 30), x ** 30);
    }
    for (const x of [...steps(-30, 30), ...steps(-2e6, 2e6)]) {
      within(sin(x), Math.sin(x), 1);
      within(cos(x), Math.cos(x), 1);
      within(atan2(Math.sin(x), Math.cos(x)), Math.atan2(Math.sin(x), Math.cos(x)), 4);
    }
  });

  it('gives the same bits on every engine', () => {
    // At each of these the built-in rounds differently on V8, on JavaScriptCore, or on both.
    expect(exp(-8.61)).toBe(0.00018227391041284548);
    expect(log(0.64)).toBe(-0.44628710262841953);
    expect(sin(0.48)).toBe(0.46177917554148284);
    expect(cos(0.88)).toBe(0.6371511441985803);
    expect(atan2(0.11, 3)).toBe(0.03665024781041163);
    expect(pow(0.03, 2.4)).toBe(0.00022135585372644263);
    expect(powInt(0.3, 8)).toBe(0.00006560999999999999);
  });

  it('is exact at the ends of each range the engine uses', () => {
    expect([exp(0), exp(-1e4), log(1), pow(0, 0.7), pow(1, 2.4), powInt(3, 0)]).toEqual([
      1, 0, 0, 0, 1, 1,
    ]);
    expect([atan2(0, 0), atan2(0, -1), atan2(2, 0), atan2(-2, 0)]).toEqual([
      0,
      Math.PI,
      Math.PI / 2,
      -Math.PI / 2,
    ]);
  });

  it('is the only inexact math the engine calls', () => {
    const src = fileURLToPath(new URL('../../src', import.meta.url));
    const exact = 'abs|ceil|floor|imul|LN2|max|min|PI|round|sqrt|SQRT2|trunc';
    const inexact = new RegExp(`Math\\.(?!(?:${exact})\\b)\\w+|\\*\\*=?`, 'g');
    const calls = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('portable.ts'))
      .flatMap((file) => {
        const code = readFileSync(`${src}/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        return [...code.matchAll(inexact)].map(([call]) => `${file}: ${call}`);
      });
    // the guest's own Math runs inside the WebAssembly sandbox, the same on every engine
    expect(calls.filter((call) => !call.startsWith('script/prelude.ts'))).toEqual([]);
  });
});

describe('length2D', () => {
  it('preserves the original brush sampling distance on both runtimes', () => {
    // Both V8 Math.hypot and separately rounded squares give 0.5385164807134505.
    expect(length2D(0.5, 0.2)).toBe(0.5385164807134504);
    expect(length2D(-0.2, 0.5)).toBe(0.5385164807134504);
  });

  it('distinguishes coincident points from deltas whose squares underflow', () => {
    const unit = 2 ** -700;
    expect(length2D(0, 0)).toBe(0);
    expect(length2D(3 * unit, 4 * unit)).toBe(5 * unit);
  });
});
