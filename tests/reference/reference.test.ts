import { describe, expect, it } from 'vitest';
import { Canvas } from '../../src/canvas/canvas.js';
import { toSpectrum } from '../../src/color/color.js';
import { Painting } from '../../src/painting/painting.js';
import { Reference } from '../../src/reference/reference.js';
import type { RgbImage } from '../../src/render/render.js';

/** An image filled by a function of pixel position returning an 8-bit grey. */
function image(width: number, height: number, grey: (x: number, y: number) => number): RgbImage {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgb.fill(grey(x, y), (y * width + x) * 3, (y * width + x) * 3 + 3);
  return { width, height, rgb };
}

describe('Reference', () => {
  it('places an image by cover, contain, or stretch', () => {
    const img = image(200, 100, () => 128);
    expect(new Reference(img, 100, 100, 'cover').placement).toEqual({
      x: -50,
      y: 0,
      w: 200,
      h: 100,
    });
    expect(new Reference(img, 100, 100, 'contain').placement).toEqual({
      x: 0,
      y: 25,
      w: 100,
      h: 50,
    });
    expect(new Reference(img, 100, 100, 'stretch').placement).toEqual({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
    });
  });

  it('samples colors at canvas points, and nothing where a contained image does not reach', () => {
    const img = image(40, 40, (x) => (x < 20 ? 0 : 255));
    const ref = new Reference(img, 100, 100, 'stretch');
    expect(ref.at(10, 50)![0]).toBeCloseTo(0, 5);
    expect(ref.at(90, 50)![1]).toBeCloseTo(1, 5);
    const mid = ref.at(49.5, 50)![0];
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
    const boxed = new Reference(
      image(200, 100, () => 255),
      100,
      100,
      'contain',
    );
    expect(boxed.at(50, 10)).toBeNull();
    expect(boxed.at(50, 50)![2]).toBeCloseTo(1, 5);
  });

  it('reads the direction an edge runs and how sharp it is', () => {
    const vertical = new Reference(
      image(100, 100, (x) => (x < 50 ? 30 : 220)),
      100,
      100,
      'stretch',
    );
    const v = vertical.edge(50, 50)!;
    expect(Math.abs(v.angle)).toBeCloseTo(Math.PI / 2, 2);
    expect(v.strength).toBeGreaterThan(0.05);
    expect(vertical.edge(10, 50)!.strength).toBeLessThan(1e-3);
    const horizontal = new Reference(
      image(100, 100, (_, y) => (y < 50 ? 30 : 220)),
      100,
      100,
      'stretch',
    );
    expect(horizontal.edge(50, 50)!.angle).toBeCloseTo(0, 2);
  });

  it('measures the painting against the reference, worst cells first', () => {
    const canvas = new Canvas(64, 64, toSpectrum('#808080'), 1, 'smooth');
    const same = new Reference(
      image(64, 64, () => 128),
      64,
      64,
      'stretch',
    );
    expect(same.diff(canvas, { x0: 0, y0: 0, x1: 64, y1: 64 }, 32).mean).toBeLessThan(0.01);
    const half = new Reference(
      image(64, 64, (x, y) => (x >= 32 && y >= 32 ? 255 : 128)),
      64,
      64,
      'stretch',
    );
    const d = half.diff(canvas, { x0: 0, y0: 0, x1: 64, y1: 64 }, 32);
    expect(d.worst[0]).toMatchObject({ x: 32, y: 32, w: 32, h: 32 });
    expect(d.worst[0]!.distance).toBeGreaterThan(0.3);
    expect(d.worst).toHaveLength(4);
    expect(d.samples).toBe(64 * 64);
  });

  it('uses the smallest stride that keeps both rounded-up axes within 250,000 samples', async () => {
    const p = await Painting.create({
      width: 1200,
      height: 1000,
      texture: 'smooth',
      seed: 7,
      reference: { image: image(1, 1, () => 0), fit: 'stretch' },
    });
    for (const [w, h, stride, samples] of [
      [500, 500, 1, 250_000],
      [960, 960, 2, 230_400],
      [1200, 900, 3, 120_000],
      // Area under one million, but stride 2 still takes 502 × 499 samples.
      [1003, 997, 3, 111_555],
    ] as const) {
      expect(p.diff({ x: 0, y: 0, w, h })).toMatchObject({ stride, samples });
    }
    expect(p.run('log(diff().stride)').log).toBe('3\n');
  });
});

describe('reference views and comparisons', () => {
  const canvas = { width: 64, height: 64, texture: 'smooth', seed: 7 } as const;
  const white = { image: image(2, 1, () => 255), fit: 'contain' } as const;

  it('ignores padding in the edge blur and compares only the overlap', async () => {
    const p = await Painting.create({ ...canvas, ground: '#808080', reference: white });
    const run = p.run(
      'log(ref.edge(32, 15), ref.edge(32, 16).strength, ref.edge(32, 47).strength, ref.edge(32, 48))',
    );
    expect(run.log).toBe('null 0 0 null\n');
    const region = { x: 10, y: 8, w: 21, h: 9 };
    expect(p.diff(region)).toMatchObject({ samples: 21, region, worst: [region] });
    expect(p.diff(region).mean).toBeCloseTo(0.4, 2);
  });

  it('keeps the painting crop and zoom, with distinct padding and unlit distance in linear gray', async () => {
    const p = await Painting.create({
      ...canvas,
      ground: '#808080',
      reference: { image: image(2, 1, (x) => (x ? 255 : 128)), fit: 'contain' },
    });
    const region = { x: -1, y: 15, w: 65, h: 2 };
    const opts = { region, zoom: 3, maxSide: 128 };
    const color = p.view(opts);
    const reference = p.view({ ...opts, mode: 'reference' });
    const difference = p.view({ ...opts, mode: 'difference' });
    for (const view of [color, reference, difference]) {
      expect(view).toMatchObject({
        scale: 2,
        region: { x: 0, y: 15, w: 64, h: 2 },
        image: { width: 128, height: 4 },
      });
    }
    const { rgb } = reference.image;
    const gray = difference.image.rgb;
    expect(rgb.slice(0, 3)).toEqual(gray.slice(0, 3));
    expect(gray[0]).not.toBe(gray[1]);
    expect(gray[0]).not.toBe(gray[16 * 3]);
    const row = 128 * 2 * 3;
    expect([...rgb.slice(row, row + 6)]).toEqual([128, 128, 128, 128, 128, 128]);
    expect([...rgb.slice(-3)]).toEqual([255, 255, 255]);
    expect(gray[row]).toBeLessThan(5);
    // Unlit mid-gray vs white is an OKLab distance of ~0.4, sRGB byte 170.
    expect(p.diff({ x: 63, y: 16, w: 1, h: 1 }).mean).toBeCloseTo(0.4, 2);
    expect([...gray.slice(-3)]).toEqual([170, 170, 170]);
    expect(p.view({ ...opts, mode: 'difference', surface: 'matte' })).toEqual(difference);
  });

  it('shows source RGB and measures wet paint at the moment of each show()', async () => {
    const source = { width: 1, height: 1, rgb: new Uint8Array([190, 60, 100]) };
    const p = await Painting.create({ ...canvas, ground: '#808080', reference: { image: source } });
    const region = { x: 32, y: 32, w: 1, h: 1 };
    expect([...p.view({ region, mode: 'reference' }).image.rgb]).toEqual([190, 60, 100]);
    const run = p.run(
      "const look = () => show({ x: 32, y: 32, w: 1, h: 1 }, { mode: 'difference' }); look(); stroke({ path: [[5, 32], [60, 32]], brush: { type: 'flat', width: 25 }, color: '#be3c64' }); look()",
    );
    expect(run.status).toBe('completed');
    expect(run.views[0]!.image.rgb[0]).toBeGreaterThan(100);
    expect(run.views[1]!.image.rgb[0]).toBeLessThan(60);
    expect(run.views[1]).toEqual(p.view({ region, mode: 'difference' }));
  });

  it('uses the same grid and downsampling in show() and view()', async () => {
    const p = await Painting.create({ ...canvas, reference: white });
    const region = { x: 8, y: 16, w: 48, h: 24 };
    const run = p.run(
      "const r = { x: 8, y: 16, w: 48, h: 24 }; for (const mode of ['reference', 'difference']) show(r, { mode, grid: 8, maxSide: 24 })",
    );
    expect(run.status).toBe('completed');
    for (const [index, mode] of (['reference', 'difference'] as const).entries()) {
      const view = p.view({ mode, region, grid: 8, maxSide: 24 });
      expect(run.views[index]).toEqual(view);
      expect(view).toMatchObject({ region, scale: 0.5, image: { width: 24, height: 12 } });
      expect(view.image.rgb[0]).not.toBe(view.image.rgb[3 * 25]);
    }
  });

  it('rejects padding-only regions and missing references even past the show() cap', async () => {
    const p = await Painting.create({ ...canvas, reference: white, limits: { views: 1 } });
    const empty = await Painting.create(canvas);
    const region = { x: 0, y: 0, w: 64, h: 8 };
    expect(() => p.diff(region)).toThrow(expect.objectContaining({ code: 'invalid_region' }));
    expect(p.run('diff({ x: 0, y: 0, w: 64, h: 8 })')).toMatchObject({
      status: 'script_error',
      error: { message: expect.stringContaining('no reference pixels') },
    });
    for (const mode of ['reference', 'difference'] as const) {
      expect(() => p.view({ mode, region })).toThrow(
        expect.objectContaining({ code: 'invalid_region' }),
      );
      expect(() => empty.view({ mode })).toThrow(expect.objectContaining({ code: 'no_reference' }));
      const run = p.run(`show(); show({ x: 0, y: 0, w: 64, h: 8 }, { mode: '${mode}' })`);
      expect(run).toMatchObject({
        status: 'script_error',
        error: { message: expect.stringContaining('no reference pixels') },
      });
      expect(empty.run(`show({ mode: '${mode}' })`)).toMatchObject({
        status: 'script_error',
        error: { message: expect.stringContaining('needs a reference image') },
      });
    }
  });
});
