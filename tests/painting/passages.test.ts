import { describe, expect, it } from 'vitest';
import {
  formatJournal,
  journalOf,
  Painting,
  PaintscriptError,
  parseJournal,
  replayJournal,
} from '../../src/index.js';

const make = (undoBytes = 1024 * 1024) =>
  Painting.create({
    width: 64,
    height: 64,
    seed: 7,
    texture: 'smooth',
    surface: 'varnish',
    limits: { undoBytes },
  });
const mark = `
brush('a', { type: 'round', width: 4 });
palette('rust', '#903125');
helper('draw', x => stroke({brush: 'a', path: [[x, 32]], color: 'rust'}));
helper('draw')(32);
`;

describe('passage boundaries', () => {
  it.each([
    'throw 12n',
    'throw undefined',
    'Promise.reject("stop"); log("next")',
    'new Promise(() => {})',
  ])('discards pixels, names and history on %s', async (end) => {
    const p = await make();
    const blank = p.image();
    for (const dryRun of [false, true]) {
      const r = p.run(`${mark}dry();${end}`, { dryRun });
      expect(r).toMatchObject({ status: 'script_error', checkpoint: 0, stats: { strokes: 1 } });
      expect(r.status === 'script_error' && r.error.message).toBeTruthy();
      expect(p.brushes).toEqual({});
      expect(p.helpers).toEqual({});
      expect(p.palette).toEqual({});
      expect(p.image()).toEqual(blank);
      expect(journalOf(p).runs).toHaveLength(0);
    }
  });

  it('rolls back host and reporting exceptions and prevents reentrant changes', async () => {
    const p = await make();
    const blank = p.image();
    const failure = new Error('report failed');
    expect(() =>
      p.run(mark, {
        get defaultView(): boolean {
          throw failure;
        },
      }),
    ).toThrow(failure);
    expect(() =>
      p.replay(mark, {
        onStroke: () => {
          throw failure;
        },
      }),
    ).toThrow(failure);
    expect(() => p.run(mark, { onStroke: () => p.revert(0) })).toThrow(PaintscriptError);
    expect(() => p.run(mark, { onStroke: () => p.run(mark) })).toThrow(PaintscriptError);
    expect(p.checkpoint).toBe(0);
    expect(p.helpers).toEqual({});
    expect(p.image()).toEqual(blank);
    expect(p.run(mark).status).toBe('completed');
    expect(p.image()).toEqual((await replayJournal(journalOf(p))).image());
  });

  it.each([1, 1024 * 1024])(
    'isolates brush copies and restores saved functions with %i undo bytes',
    async (budget) => {
      const p = await make(budget);
      expect(p.run(mark).status).toBe('completed');
      p.brushes.a!.width = 24;
      p.helpers.draw = '() => 0';
      expect(
        p.run("helper('draw', () => 0); brush('a', {type:'flat',width:8}); dry()").status,
      ).toBe('completed');
      p.revert(1);
      expect(p.brushes.a?.width).toBe(4);
      p.run("helper('draw', () => 0)", { dryRun: true });
      const r = p.run("log(helper()); helper('draw')(44)");
      expect(r.log).toBe('["draw"]\n');
      expect(r.stats.strokes).toBe(1);
      const replay = await replayJournal(parseJournal(formatJournal(journalOf(p))));
      expect(replay.image()).toEqual(p.image());
      expect(replay.helpers).toEqual(p.helpers);
      expect(replay.brushes.a?.width).toBe(4);
    },
  );

  it('validates helper definitions and relief', async () => {
    const p = await make();
    for (const code of [
      "helper('missing')",
      "helper('bad', 42)",
      "helper('native', Math.sin)",
      "helper('', x => x)",
      "stroke({brush:{type:'flat',width:4},path:[[8,8]],relief:2})",
    ]) {
      expect(p.run(code).status).toBe('script_error');
    }
    expect(p.run("helper('twice', function twice(n){return n*2})").status).toBe('completed');
    expect(p.run("log(helper('twice')(3))").log).toBe('6\n');
  });

  it('distinguishes a faint deposit from an empty stroke', async () => {
    const p = await make();
    const before = p.image();
    const brush = "brush('soft',{type:'soft',width:10});";
    const r = p.run(
      `${brush}stroke({path:[[8,32],[56,32]],brush:'soft',pressure:0.05,color:'#fff'})`,
    );
    expect(r.stats.covered?.p50).toBe(0);
    expect(r.stats.emptyStrokes).toBe(0);
    expect(p.image()).not.toEqual(before);
    expect(r.observations).toEqual([]);
    const empty = p.run("stroke({path:[[20,10]],brush:'soft'})");
    expect(empty.stats.emptyStrokes).toBe(1);
    expect(empty.observations).toContain('1 of 1 strokes laid no paint on the canvas');
  });

  it('samples the exact lit PNG color on the host and in a script', async () => {
    const p = await make();
    p.run(mark);
    const { rgb } = p.image();
    const hex = (i: number) => `#${Buffer.from(rgb.subarray(i * 3, i * 3 + 3)).toString('hex')}`;
    expect(p.lit(31.9, 32)).toBe(hex(32 * 64 + 32));
    expect(p.lit(-4, 80)).toBe(hex(63 * 64));
    expect(p.run('log(lit(32,32))').log.trim()).toBe(hex(32 * 64 + 32));
    expect(() => p.lit(Number.NaN, 0)).toThrow(PaintscriptError);
  });
});
