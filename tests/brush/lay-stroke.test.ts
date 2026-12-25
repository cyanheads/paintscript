import { describe, expect, it } from 'vitest';
import type { BrushType, StrokeSpec } from '../../src/brush/brush.js';
import { layStroke } from '../../src/brush/lay-stroke.js';
import { Canvas, type PixelRect, type Texture } from '../../src/canvas/canvas.js';
import { describeSpectrum, toSpectrum } from '../../src/color/color.js';
import { NB, spectrumToLinearRgb } from '../../src/color/spectrum.js';

const W = 200;
const H = 100;
const fresh = (seed = 3, texture: Texture = 'fine_weave', ground = '#808080') =>
  new Canvas(W, H, toSpectrum(ground), seed, texture);
const red = toSpectrum('#e92621');
const white = toSpectrum('#f4f1e8');

/**
 * OKLab distance from a color to the mean color of the painted pixels in a rectangle
 * (the mean, so per-bristle tint variation cancels and only show-through remains).
 */
function distanceTo(
  c: Canvas,
  color: Float32Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const target = describeSpectrum(color).oklab;
  const R = new Float32Array(NB);
  const sum = { l: 0, a: 0, b: 0 };
  let n = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      if (c.V[y * W + x]! < 0.05) continue;
      const { oklab } = describeSpectrum(c.reflectanceAt(y * W + x, R));
      sum.l += oklab.l;
      sum.a += oklab.a;
      sum.b += oklab.b;
      n++;
    }
  return Math.hypot(sum.l / n - target.l, sum.a / n - target.a, sum.b / n - target.b);
}

const painted = (c: Canvas, x: number, y: number) => c.V[y * W + x]! > 0.004;

describe('layStroke', () => {
  it('lays wet paint along its path and nowhere far from it', () => {
    const c = fresh();
    layStroke(c, {
      path: [
        [10, 50],
        [190, 50],
      ],
      brush: { type: 'flat', width: 12 },
      color: red,
    });
    expect(c.V[50 * W + 100]!).toBeGreaterThan(0);
    for (let x = 0; x < W; x++) {
      expect(c.V[30 * W + x]).toBe(0);
      expect(c.V[70 * W + x]).toBe(0);
    }
  });

  it('is deterministic for a seed and differs across seeds', () => {
    const a = fresh(3);
    const b = fresh(3);
    const d = fresh(4);
    const st: StrokeSpec = {
      path: [
        [10, 30],
        [100, 60],
        [190, 35],
      ],
      brush: { type: 'round', width: 9 },
      color: red,
    };
    for (const c of [a, b, d]) layStroke(c, st);
    expect(Buffer.from(a.V.buffer).equals(Buffer.from(b.V.buffer))).toBe(true);
    expect(Buffer.from(a.V.buffer).equals(Buffer.from(d.V.buffer))).toBe(false);
  });

  it('hides the ground in one full-load opaque pass; semi-opaque and glaze let it through', () => {
    const hide = (paint: StrokeSpec['paint']) => {
      const c = fresh();
      layStroke(c, {
        path: [
          [10, 50],
          [190, 50],
        ],
        brush: { type: 'flat', width: 30 },
        color: red,
        load: 1,
        ...(paint ? { paint } : {}),
      });
      return distanceTo(c, red, 80, 45, 120, 55);
    };
    expect(hide('opaque')).toBeLessThan(0.01);
    expect(hide('semi_opaque')).toBeGreaterThan(0.03);
    expect(hide('glaze')).toBeGreaterThan(0.1);
  });

  it('dry() moves wet paint into the base', () => {
    const c = fresh();
    layStroke(c, {
      path: [
        [10, 50],
        [190, 50],
      ],
      brush: { type: 'flat', width: 12 },
      color: red,
    });
    const i = 50 * W + 100;
    const before = c.baseR[i * NB + 7]!;
    c.dry();
    expect(c.V[i]).toBe(0);
    expect(c.baseR[i * NB + 7]).not.toBe(before);
    expect(c.baseH[i]!).toBeGreaterThan(c.weave[i]!);
  });

  it('keeps every band finite when an empty strand first touches wet paint at zero pressure', () => {
    const c = fresh(7, 'smooth');
    const brush = { type: 'flat', width: 16, streak: 0, splay: 0 } as const;
    const pass = {
      path: [
        [8, 32],
        [56, 32],
      ],
      brush,
      color: red,
    };
    layStroke(c, pass);
    const still = c.V.slice();
    expect(layStroke(c, { path: pass.path, brush, pressure: 0 })).toMatchObject({
      bbox: null,
      pickedUp: 0,
    });
    expect(c.V).toEqual(still);
    const finite = () => {
      for (const band of [c.V, c.K, c.S, c.baseH, c.baseR])
        expect(band.every(Number.isFinite)).toBe(true);
    };
    layStroke(c, {
      brush: { ...brush, width: 10 },
      path: [
        [15, 32, 0],
        [50, 32, 1],
      ],
    });
    finite();
    c.dry();
    finite();
    layStroke(c, { ...pass, color: white });
    finite();
  });

  it('keeps a bristle in each narrow fan tuft and separates wide tufts', () => {
    for (const width of [1, 2, 3, 4, 5, 6, 7, 8, 48]) {
      const c = fresh(7, 'smooth');
      const result = layStroke(c, {
        path: [
          [8, 50],
          [156, 50],
        ],
        brush: { type: 'fan', width, splay: 0, streak: 0 },
        color: white,
        pressure: 1,
        load: 1,
      });
      expect(result.covered).toBeGreaterThan(0);
      if (width === 48) {
        // A dry channel flanked on both sides by paint distinguishes the fan from a flat.
        const across = Array.from({ length: width }, (_, i) => painted(c, 80, i + 26));
        expect(across.some((wet, i) => !wet && across[i - 1] && across[i + 1])).toBe(true);
      }
    }
  });

  it('scumbles the tops of dried knife marks only when relief contact is requested', () => {
    const pass = (relief: number) => {
      const c = fresh(7, 'smooth');
      layStroke(c, {
        path: [
          [100, 10],
          [100, 90],
        ],
        brush: { type: 'knife', width: 6 },
        load: 1,
        color: red,
      });
      c.dry();
      layStroke(c, {
        path: [
          [30, 50],
          [170, 50],
        ],
        brush: { type: 'flat', width: 22, streak: 0, splay: 0 },
        color: white,
        contact: 0.2,
        relief,
      });
      return c;
    };
    const plain = pass(0);
    const raised = pass(1);
    expect(plain.V[50 * W + 100]).toBe(0);
    expect(raised.V[50 * W + 100]).toBeGreaterThan(0.1);
    expect(raised.V[50 * W + 50]).toBe(0);
  });

  it('holds a thin line without dashes', () => {
    for (const width of [2, 3, 4]) {
      const c = fresh();
      layStroke(c, {
        path: [
          [20, 20],
          [180, 70],
        ],
        brush: { type: 'round', width },
        color: red,
      });
      for (let x = 30; x <= 170; x++) {
        const y = Math.round(20 + ((x - 20) * 50) / 160);
        expect(painted(c, x, y - 1) || painted(c, x, y) || painted(c, x, y + 1)).toBe(true);
      }
    }
  });

  describe('at widths of a pixel or two', () => {
    const ink = toSpectrum('#000000');
    const paper = toSpectrum('#f0f0f0');
    const blank = (ground: Float32Array) => new Canvas(W, H, ground, 7, 'smooth');
    const brush = (width: number) => ({ type: 'round', width, streak: 0 }) as const;
    const green = (R: Float32Array) => spectrumToLinearRgb(R)[1];
    /** How far a pixel has gone from the ground's color to the paint's, 0–1, in the linear light the eye averages. */
    const share = (c: Canvas, x: number, y: number, paint = ink, ground = paper) =>
      (green(c.reflectanceAt(y * W + x, new Float32Array(NB))) - green(ground)) /
      (green(paint) - green(ground));
    /** Apparent width in px of a line drawn across the canvas at height `y`: its share summed across it. */
    const lineWidth = (
      width: number,
      y: number,
      { paint = ink, ground = paper, type = 'round' as BrushType } = {},
    ) => {
      const c = blank(ground);
      const path = [
        [20, y],
        [180, y],
      ];
      layStroke(c, { path, brush: { ...brush(width), type }, color: paint, load: 1, pressure: 1 });
      let sum = 0;
      for (let d = -8; d <= 8; d++) sum += share(c, 100, Math.round(y) + d, paint, ground);
      return sum;
    };

    it.each([50, 50.25, 50.5])('draws a line about as wide as its brush at y = %d', (y) => {
      for (const [paint, ground] of [
        [ink, paper],
        [paper, ink],
      ])
        for (const width of [0.5, 1, 1.5, 2]) {
          const looks = lineWidth(width, y, { paint, ground });
          expect(looks).toBeGreaterThan(width * 1.05);
          expect(looks).toBeLessThan(width * 1.35);
        }
      for (const type of ['round', 'fan'] as const) {
        const widths = [0.5, 1, 1.25, 1.5, 2, 2.5, 3, 3.5].map((w) => lineWidth(w, y, { type }));
        for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeGreaterThan(widths[i - 1]!);
      }
    });

    it('lays a hairline evenly from one tip to the other', () => {
      const c = fresh(3, 'smooth');
      const path = [
        [20.3, 10],
        [20.3, 40],
      ];
      layStroke(c, { path, brush: { type: 'round', width: 1, streak: 0 }, color: red });
      const row = (y: number) => {
        let sum = 0;
        for (let x = 15; x < 26; x++) sum += c.cover[y * W + x]!;
        return sum;
      };
      for (let y = 12; y <= 38; y++) expect(Math.abs(row(y) / row(25) - 1)).toBeLessThan(0.15);
    });

    it('shrinks a dab with its brush', () => {
      const dabs = [0.5, 1, 1.5, 2, 3].map((width) => {
        const c = blank(paper);
        layStroke(c, { path: [[100, 50]], brush: brush(width), color: ink, load: 1, pressure: 1 });
        let sum = 0;
        for (let y = 42; y <= 58; y++) for (let x = 92; x <= 108; x++) sum += share(c, x, y);
        return sum;
      });
      for (let i = 1; i < dabs.length; i++) expect(dabs[i]).toBeGreaterThan(dabs[i - 1]! * 1.5);
      expect(dabs[1]).toBeLessThan(1.2);
    });

    it('counts the pixels a dab finer than the grid paints', () => {
      const res = layStroke(blank(paper), { path: [[100, 50]], brush: brush(0.5), color: ink });
      expect(res.covered).toBeGreaterThan(0);
      expect(res.gaps).toBe(0);
    });

    it('presses nothing for a dab at zero pressure', () => {
      const c = blank(paper);
      const res = layStroke(c, { path: [[100, 50, 0]], brush: brush(1), color: ink });
      expect(res).toMatchObject({ bbox: null, covered: 0 });
    });

    it('keeps the paper beside a hairline when it dries, and shows one drawn into wet paint', () => {
      const line: StrokeSpec = {
        path: [
          [20, 50],
          [180, 50],
        ],
        brush: brush(1),
        color: ink,
        load: 1,
        pressure: 1,
      };
      const c = blank(paper);
      layStroke(c, line);
      const wet = share(c, 100, 51);
      expect(wet).toBeLessThan(0.4);
      c.dry();
      expect(share(c, 100, 51)).toBeCloseTo(wet, 5);

      const over = blank(paper);
      layStroke(over, { ...line, brush: { type: 'flat', width: 30 }, color: white });
      const before = share(over, 100, 50);
      layStroke(over, line);
      expect(share(over, 100, 50)).toBeGreaterThan(before + 0.2);
    });

    it('never lightens wet paint by drawing a darker line into it', () => {
      const bands = (c: Canvas) =>
        Array.from({ length: W * H }, (_, i) => c.reflectanceAt(i, new Float32Array(NB)));
      for (const under of ['transparent', 'glaze', 'semi_opaque', 'opaque'] as const)
        for (const over of ['transparent', 'glaze', 'opaque'] as const) {
          const c = fresh(3, 'smooth', '#efe9dc');
          layStroke(c, {
            path: [
              [-10, 50],
              [210, 50],
            ],
            brush: { type: 'flat', width: 40, streak: 0 },
            color: toSpectrum('#8a8b90'),
            paint: under,
            load: 0.3,
          });
          const before = bands(c);
          layStroke(c, {
            path: [
              [100.3, 5],
              [103, 95],
            ],
            brush: { type: 'round', width: 1.5 },
            color: toSpectrum('#22232a'),
            paint: over,
          });
          const lighter = bands(c).map((R, i) => Math.max(...R.map((v, b) => v - before[i]![b]!)));
          // cover follows the average over the bands, so a single one can give by a hair
          expect(Math.max(...lighter), `${over} over ${under}`).toBeLessThan(0.01);
        }
    });

    describe('beside a wide stroke', () => {
      const hair: StrokeSpec = {
        path: [
          [20, 50],
          [180, 50],
        ],
        brush: brush(1),
        color: ink,
        load: 1,
        pressure: 1,
      };
      const wide = (o: Partial<StrokeSpec>): StrokeSpec => ({
        path: hair.path,
        brush: { type: 'soft', width: 80 },
        load: 0.7,
        pressure: 1,
        ...o,
      });
      /** Apparent width of the line at `x`, against the color its rows had without it. */
      const widthOver = (line: Canvas, plain: Canvas, x = 100) => {
        const at = (c: Canvas, y: number) =>
          green(c.reflectanceAt(y * W + x, new Float32Array(NB)));
        let sum = 0;
        for (let y = 42; y <= 58; y++)
          sum += (at(line, y) - at(plain, y)) / (green(ink) - at(plain, y));
        return sum;
      };
      const lay = (...strokes: (StrokeSpec | 'dry')[]) => {
        const c = blank(paper);
        for (const s of strokes)
          if (s === 'dry') c.dry();
          else layStroke(c, s);
        return c;
      };
      const alone = widthOver(lay(hair), blank(paper));

      it.each([
        ['clear medium', wide({ paint: 'medium' })],
        [
          'a thin wash',
          wide({ paint: 'glaze', color: toSpectrum('#c08a2c'), load: 0.3, thinner: 1 }),
        ],
      ])(
        'keeps a hairline fine in wet %s, and under the faint rim of a stroke of it',
        (_, film) => {
          expect(widthOver(lay(film, hair), lay(film))).toBeLessThan(alone * 1.25);
          const across = { ...film, path: [[100, -20] as const, [100, 120] as const] };
          const line = lay(hair, across);
          for (const x of [66, 68, 132, 134])
            expect(widthOver(line, lay(across), x)).toBeLessThan(alone * 1.25);
        },
      );

      it('draws a hairline as fine over dried paint as over bare ground', () => {
        const coat = wide({ brush: { type: 'flat', width: 30 }, color: white, load: 1 });
        expect(widthOver(lay(coat, 'dry', hair), lay(coat))).toBeCloseTo(alone, 1);
      });

      it('leaves no ground showing beside a wet hairline under a full opaque stroke', () => {
        const coat = wide({ brush: { type: 'flat', width: 30, streak: 0 }, color: ink, load: 1 });
        const c = lay(hair, coat);
        for (let y = 48; y <= 52; y++) expect(share(c, 100, y)).toBeGreaterThan(0.99);
      });
    });
  });

  it('thins a round brush to a point with end: "taper"', () => {
    const c = fresh();
    layStroke(c, {
      path: [
        [20, 50],
        [180, 50],
      ],
      brush: { type: 'round', width: 20 },
      color: red,
      end: 'taper',
    });
    const across = (x: number) => {
      let n = 0;
      for (let y = 30; y < 70; y++) if (painted(c, x, y)) n++;
      return n;
    };
    expect(across(100)).toBeGreaterThan(12);
    expect(across(178)).toBeLessThan(6);
  });

  it('presses a one-point round dab into a disc', () => {
    const c = fresh(3, 'smooth');
    const res = layStroke(c, {
      path: [[100, 50]],
      brush: { type: 'round', width: 20 },
      color: red,
    });
    expect(res.bbox).not.toBeNull();
    const { x0, x1, y0, y1 } = res.bbox!;
    const ratio = (x1 - x0) / (y1 - y0);
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(1.25);
    expect(res.covered).toBeGreaterThan(0.5 * Math.PI * 8 * 8);
    expect(res.length).toBe(0);
  });

  it.each(['round', 'soft', 'filbert'] as const)(
    'covers at least the dab footprint with a %s stroke shorter than its brush, and grows from there',
    (type) => {
      const width = 60;
      /** Pixels holding visible paint after one stroke of `length` px (0 is a dab) through the middle. */
      const wetPixels = (length: number, pressure: number) => {
        const c = fresh(7, 'smooth');
        layStroke(c, {
          path: length
            ? [
                [100 - length / 2, 50],
                [100 + length / 2, 50],
              ]
            : [[100, 50]],
          angle: 0,
          brush: { type, width, streak: 0 },
          color: red,
          load: 1,
          pressure,
        });
        return Array.from(c.V.keys()).filter((i) => c.V[i]! > 0.03);
      };
      const extent = (pixels: number[]) => {
        const xs = pixels.map((i) => i % W);
        return Math.max(...xs) - Math.min(...xs) + 1;
      };
      for (const pressure of [0.5, 1]) {
        const dab = wetPixels(0, pressure);
        let last = extent(dab);
        for (const length of [2, 12, 40, 80, 120]) {
          const stroke = wetPixels(length, pressure);
          const covered = new Set(stroke);
          expect(dab.filter((i) => !covered.has(i)).length / dab.length).toBeLessThan(0.03);
          expect(extent(stroke)).toBeGreaterThanOrEqual(last - 1);
          last = extent(stroke);
        }
        // a stroke at least twice as long as its footprint still ends where its path does
        expect(last).toBeLessThanOrEqual(122);
      }
    },
  );

  it.each(['taper', 'flick'] as const)(
    'presses a stroke shorter than its brush in full before it thins to a %s',
    (end) => {
      const spread = (path: StrokeSpec['path']) => {
        const c = fresh(7, 'smooth');
        const brush = { type: 'round', width: 40, streak: 0 } as const;
        layStroke(c, { path, brush, color: red, load: 1, pressure: 1, end });
        const column = (x: number) => {
          let n = 0;
          for (let y = 0; y < H; y++) if (c.V[y * W + x]! > 0.03) n++;
          return n;
        };
        return Array.from({ length: W }, (_, x) => column(x));
      };
      const dab = Math.max(...spread([[100, 50]]));
      const columns = spread([
        [90, 50],
        [110, 50],
      ]);
      const widest = columns.indexOf(Math.max(...columns));
      expect(columns[widest]).toBeGreaterThan(dab * 0.9);
      const last = columns.findLastIndex((n) => n > 0);
      expect(columns[last - 1]).toBeLessThan(dab * 0.4);
      expect(widest).toBeLessThan(last - 8);
    },
  );

  it('leaves no holes inside a soft dab on a smooth panel', () => {
    const c = fresh(3, 'smooth');
    for (let k = 0; k < 20; k++)
      layStroke(c, {
        path: [[20 + k * 8, 50]],
        brush: { type: 'soft', width: 8 },
        color: white,
        pressure: 0.6,
      });
    for (let k = 0; k < 20; k++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) expect(painted(c, 20 + k * 8 + dx, 50 + dy)).toBe(true);
  });

  it('skips across the weave with low contact, more than at full contact', () => {
    const gaps = (texture: Texture, contact: number) => {
      const c = fresh(3, texture);
      return layStroke(c, {
        path: [
          [10, 50],
          [190, 50],
        ],
        brush: { type: 'knife', width: 30 },
        color: white,
        contact,
      }).gaps;
    };
    expect(gaps('coarse_weave', 0.3)).toBeGreaterThan(gaps('coarse_weave', 1) + 0.15);
    expect(gaps('paper', 0.3)).toBeGreaterThan(gaps('paper', 1) + 0.15);
  });

  it('varies weave thread height irregularly instead of repeating an exact checkerboard', () => {
    const c = fresh(7, 'coarse_weave');
    // across a 10 px nominal period, identical offsets should not repeat identically
    let diffs = 0;
    for (let x = 20; x < 180; x += 10)
      if (Math.abs(c.weave[50 * W + x]! - c.weave[50 * W + x + 10]!) > 0.015) diffs++;
    expect(diffs).toBeGreaterThan(5);
  });

  it('rounds start and lift ends on round, soft, and filbert while keeping flat square', () => {
    const ink = toSpectrum('#1b2a44');
    const colHeight = (c: Canvas, x: number, y: number) => {
      let n = 0;
      for (let d = -35; d <= 35; d++) if (painted(c, x, y + d)) n++;
      return n;
    };
    for (const type of ['round', 'soft', 'filbert'] as const) {
      const c = new Canvas(240, 120, toSpectrum('#808080'), 7, 'smooth');
      const pxPainted = (x: number, y: number) => c.V[y * 240 + x]! > 0.004;
      const col = (x: number) => {
        let n = 0;
        for (let d = -45; d <= 45; d++) if (pxPainted(x, 60 + d)) n++;
        return n;
      };
      layStroke(c, {
        path: [
          [40, 60],
          [200, 60],
        ],
        brush: { type, width: 60, streak: 0 },
        color: ink,
      });
      const mid = col(120);
      expect(col(40)).toBeLessThan(mid * 0.55);
      expect(col(200)).toBeLessThan(mid * 0.55);
    }
    const flat = fresh(7, 'smooth');
    layStroke(flat, {
      path: [
        [30, 50],
        [170, 50],
      ],
      brush: { type: 'flat', width: 40, streak: 0 },
      color: ink,
    });
    expect(colHeight(flat, 30, 50)).toBeGreaterThan(colHeight(flat, 100, 50) * 0.9);
  });

  it('fades a soft brush rim smoothly to zero cover without a hard step', () => {
    const c = new Canvas(300, 200, toSpectrum('#d9d3c4'), 7, 'smooth');
    const ink = toSpectrum('#1b2a44');
    const inkLab = describeSpectrum(ink).oklab;
    const gLab = describeSpectrum(toSpectrum('#d9d3c4')).oklab;
    const dist = (a: typeof inkLab, b: typeof inkLab) =>
      Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b);
    const baseDist = dist(inkLab, gLab);
    const R = new Float32Array(NB);
    const cover = (x: number, y: number) => {
      const lab = describeSpectrum(c.reflectanceAt(y * 300 + x, R)).oklab;
      return 1 - dist(lab, inkLab) / baseDist;
    };
    layStroke(c, {
      path: [
        [40, 100],
        [260, 100],
      ],
      brush: { type: 'soft', width: 60 },
      color: ink,
    });
    // cover falls monotonically near the edge and reaches near-zero before dropping to 0
    const profile = [16, 18, 20, 22, 24, 26].map((d) => cover(150, 100 + d));
    for (let i = 1; i < profile.length; i++)
      expect(profile[i]!).toBeLessThanOrEqual(profile[i - 1]! + 0.01);
    const lastPositive = profile.findLast((v) => v > 0.005) ?? 0;
    expect(lastPositive).toBeLessThan(0.1);
  });

  it('loads clear medium onto dry canvas even when color is omitted', () => {
    const c = fresh(1, 'smooth');
    const res = layStroke(c, {
      path: [
        [20, 50],
        [180, 50],
      ],
      brush: { type: 'soft', width: 24 },
      paint: 'medium',
      load: 0.9,
    });
    expect(res.covered).toBeGreaterThan(500);
    expect(c.V[50 * W + 100]!).toBeGreaterThan(0.1);
  });

  it('closes outer-bend pinholes on wide curved strokes', () => {
    const c = new Canvas(300, 300, toSpectrum('#d9d3c4'), 1, 'smooth');
    layStroke(c, {
      path: [
        [60, 240],
        [150, 80],
        [240, 240],
      ],
      brush: { type: 'soft', width: 100 },
      color: toSpectrum('#1b2a44'),
      load: 1,
    });
    let holes = 0;
    for (let y = 50; y < 180; y++)
      for (let x = 100; x < 200; x++)
        if (
          c.V[y * 300 + x] === 0 &&
          c.V[y * 300 + x - 1]! > 0 &&
          c.V[y * 300 + x + 1]! > 0 &&
          c.V[(y - 1) * 300 + x]! > 0 &&
          c.V[(y + 1) * 300 + x]! > 0
        )
          holes++;
    expect(holes).toBe(0);
  });

  it('never drops every clump on a narrow splayed brush', () => {
    const c = fresh(42, 'smooth');
    for (let i = 0; i < 80; i++) {
      const res = layStroke(c, {
        path: [
          [20, 50],
          [180, 50],
        ],
        brush: { type: 'splayed', width: 5 },
        color: red,
      });
      expect(res.covered).toBeGreaterThan(0);
    }
  });

  it('does not overshoot backwards on unevenly spaced spline control points', () => {
    const c = new Canvas(400, 100, toSpectrum('#d9d3c4'), 1, 'smooth');
    const res = layStroke(c, {
      path: [
        [100, 50],
        [105, 50],
        [350, 50],
      ],
      brush: { type: 'round', width: 4 },
      color: red,
    });
    expect(res.bbox!.x0).toBeGreaterThanOrEqual(96);
    expect(res.length).toBeCloseTo(250, 0);
  });

  it('keeps soft brush reservoir uniform across strands on wide washes', () => {
    const c = new Canvas(400, 160, toSpectrum('#d9d3c4'), 7, 'smooth');
    layStroke(c, {
      path: [
        [20, 80],
        [380, 80],
      ],
      brush: { type: 'soft', width: 100, reservoir: 0.4 },
      color: toSpectrum('#2b4f8c'),
      paint: 'transparent',
      thinner: 0.6,
      load: 0.85,
    });
    // symmetry across the centerline confirms no per-strand random depletion or moiré
    for (let d = 4; d <= 24; d += 4)
      expect(Math.abs(c.V[(80 - d) * 400 + 320]! - c.V[(80 + d) * 400 + 320]!)).toBeLessThan(0.02);
  });

  describe('measurements', () => {
    it('reports a stroke on a dry canvas as unmixed and one through wet paint as mixed', () => {
      const c = fresh();
      const first = layStroke(c, {
        path: [
          [10, 50],
          [190, 50],
        ],
        brush: { type: 'flat', width: 24 },
        color: red,
      });
      expect(first.mixed).toBeLessThan(0.1);
      expect(first.covered).toBeGreaterThan(160 * 20);
      expect(first.length).toBeCloseTo(180, 0);
      const second = layStroke(c, {
        path: [
          [10, 50],
          [190, 50],
        ],
        brush: { type: 'flat', width: 20 },
        color: white,
      });
      expect(second.mixed).toBeGreaterThan(0.3);
      expect(second.pickedUp).toBeGreaterThan(0);
    });

    it('bounds what it changed inside the rectangle it announced', () => {
      const c = fresh();
      let announced: PixelRect | undefined;
      const res = layStroke(
        c,
        {
          path: [
            [30, 20],
            [100, 80],
            [170, 30],
          ],
          brush: { type: 'splayed', width: 18 },
          color: red,
        },
        {
          beforeWrite: (rect) => {
            announced = rect;
          },
        },
      );
      const b = res.bbox!;
      expect(announced).toBeDefined();
      expect(b.x0).toBeGreaterThanOrEqual(announced!.x0);
      expect(b.y0).toBeGreaterThanOrEqual(announced!.y0);
      expect(b.x1).toBeLessThanOrEqual(announced!.x1);
      expect(b.y1).toBeLessThanOrEqual(announced!.y1);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
          if (c.V[y * W + x]! > 0)
            expect(x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1).toBe(true);
    });

    it('reports a stroke entirely off the canvas as empty', () => {
      const c = fresh();
      const res = layStroke(c, {
        path: [
          [-300, -300],
          [-200, -250],
        ],
        brush: { type: 'flat', width: 10 },
        color: red,
      });
      expect(res).toMatchObject({ bbox: null, covered: 0 });
    });
  });
});
