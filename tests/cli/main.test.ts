import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main } from '../../src/cli/main.js';
import { decodePng } from '../../src/image/png.js';
import { parseJournal } from '../../src/journal/journal.js';
import { VOCABULARY_DTS } from '../../src/script/vocabulary-dts.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'paintscript-cli-'));
  await writeFile(
    join(dir, 'a.js'),
    "brush('b', { type: 'flat', width: 12 });\nstroke({ path: [[10, 20], [110, 30]], brush: 'b', color: '#2f5fa8' });\nlog('first');",
  );
  await writeFile(
    join(dir, 'b.js'),
    "stroke({ path: [[20, 60], [100, 70]], brush: 'b', color: '#c0392b' });",
  );
  await writeFile(
    join(dir, 'bad.js'),
    "stroke({ path: [[1, 1]], brush: 'b', color: '#fff' });\nstroke({ path: [[1, 1]], brush: 'nope' });",
  );
});
afterAll(async () => {
  await rm(dir, { recursive: true });
});

async function cli(...argv: string[]) {
  let out = '';
  let err = '';
  const code = await main(argv, { out: (t) => (out += t), err: (t) => (err += t) });
  return { code, out, err };
}

describe('paintscript', () => {
  it('prints the vocabulary', async () => {
    expect(await cli('vocabulary')).toEqual({ code: 0, out: VOCABULARY_DTS, err: '' });
  });

  it('runs scripts to a painting, a journal, and a timelapse, and replays the journal exactly', async () => {
    const f = (n: string) => join(dir, n);
    const run = await cli(
      'run',
      f('a.js'),
      f('b.js'),
      '--out',
      f('p.png'),
      '--journal',
      f('j.jsonl'),
      '--timelapse',
      f('t.gif'),
      '--width',
      '120',
      '--height',
      '80',
      '--seed',
      '9',
      '--texture',
      'smooth',
      '--surface',
      'matte',
    );
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(run.out).toContain('canvas 120×80, seed 9');
    expect(run.out).toContain('  first');
    const png = decodePng(await readFile(f('p.png')));
    expect([png.width, png.height]).toEqual([120, 80]);
    expect(parseJournal(await readFile(f('j.jsonl'), 'utf8')).runs.map((r) => r.label)).toEqual([
      'a.js',
      'b.js',
    ]);
    expect((await readFile(f('t.gif'))).subarray(0, 6).toString()).toBe('GIF89a');
    const replay = await cli('replay', f('j.jsonl'), '--out', f('q.png'));
    expect(replay.code).toBe(0);
    expect(await readFile(f('q.png'))).toEqual(await readFile(f('p.png')));

    // continue from an existing journal with --from
    const part = await cli(
      'run',
      f('a.js'),
      '--out',
      f('a.png'),
      '--journal',
      f('a.jsonl'),
      '--width',
      '120',
      '--height',
      '80',
      '--seed',
      '9',
      '--texture',
      'smooth',
      '--surface',
      'matte',
    );
    expect(part.code).toBe(0);
    const resumed = await cli(
      'run',
      f('b.js'),
      '--from',
      f('a.jsonl'),
      '--out',
      f('resumed.png'),
      '--journal',
      f('resumed.jsonl'),
    );
    expect(resumed.code).toBe(0);
    expect(resumed.out).toContain('resumed ');
    expect(await readFile(f('resumed.png'))).toEqual(await readFile(f('p.png')));
    expect(parseJournal(await readFile(f('resumed.jsonl'), 'utf8')).runs).toHaveLength(2);
    const conflict = await cli(
      'run',
      f('b.js'),
      '--from',
      f('a.jsonl'),
      '--out',
      f('resumed.png'),
      '--width',
      '200',
    );
    expect(conflict.code).toBe(2);
    expect(conflict.err).toContain('--width cannot be used with --from');
  });

  it('names the engine that repaints an older journal exactly', async () => {
    const f = (n: string) => join(dir, n);
    const size = ['--width', '120', '--height', '80'];
    await cli('run', f('a.js'), '--out', f('own.png'), '--journal', f('own.jsonl'), ...size);
    const text = await readFile(f('own.jsonl'), 'utf8');
    const painted = async (engine: string) => {
      const path = f('other.jsonl');
      await writeFile(path, text.replace(/"engine":"[^"]*"/, `"engine":${JSON.stringify(engine)}`));
      return path;
    };
    for (const command of [
      ['replay', await painted('0.3.0')],
      ['run', f('b.js'), '--from', await painted('0.3.0')],
    ]) {
      const { code, err } = await cli(...command, '--out', f('other.png'));
      expect(code).toBe(0);
      expect(err).toContain('painted by engine 0.3.0');
      expect(err).toContain('npx paintscript@0.3.0');
    }
    // a journal can come from anyone, so only a version number goes into a command to copy
    const odd = await cli('replay', await painted('0.3.0; echo hi'), '--out', f('other.png'));
    expect(odd.err).toContain('may not match');
    expect(odd.err).not.toContain('npx');
    expect((await cli('replay', f('own.jsonl'), '--out', f('own.png'))).err).toBe('');
  });

  it('exempts only the journal history from the clock on --from', async () => {
    const file = (name: string) => join(dir, name);
    const saved = file('history.jsonl');
    expect(
      (
        await cli(
          'run',
          file('a.js'),
          '--out',
          file('history.png'),
          '--journal',
          saved,
          '--width',
          '120',
          '--height',
          '80',
        )
      ).code,
    ).toBe(0);
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 61_000));
    try {
      const resumed = await cli('run', file('b.js'), '--from', saved, '--out', file('late.png'));
      expect(resumed.out).toContain('resumed ');
      expect(resumed.code).toBe(1);
      expect(resumed.err).toContain('b.js: stopped at the time limit');
    } finally {
      clock.mockRestore();
    }
  });

  it('saves show() views with --views, and says so when they are not saved', async () => {
    await writeFile(
      join(dir, 'look.js'),
      "show(undefined, { mode: 'value', maxSide: 40 }); show({ x: 0, y: 0, w: 60, h: 40 }, { mode: 'squint', maxSide: 30 });",
    );
    const size = ['--width', '120', '--height', '80'];
    const saved = await cli(
      'run',
      join(dir, 'look.js'),
      '--out',
      join(dir, 'look.png'),
      '--views',
      join(dir, 'views'),
      ...size,
    );
    expect(saved.code).toBe(0);
    expect(saved.out).toContain(`view ${join(dir, 'views', 'look-1-value.png')}`);
    const squint = decodePng(await readFile(join(dir, 'views', 'look-2-squint.png')));
    expect(Math.max(squint.width, squint.height)).toBe(30);
    const unsaved = await cli('run', join(dir, 'look.js'), '--out', join(dir, 'look.png'), ...size);
    expect(unsaved.out).toContain('2 show() views not saved; pass --views <dir>');
  });

  it('creates the folders its output files go in', async () => {
    const out = (name: string) => join(dir, 'made', name, 'file');
    const size = ['--width', '120', '--height', '80'];
    const journal = out('journal');
    const run = await cli(
      ...['run', join(dir, 'a.js'), '--out', out('png'), '--journal', journal],
      ...['--timelapse', out('gif'), ...size],
    );
    expect(run).toMatchObject({ code: 0, err: '' });
    const replay = await cli('replay', journal, '--out', out('again'));
    expect(replay).toMatchObject({ code: 0, err: '' });
    expect(await readFile(out('again'))).toEqual(await readFile(out('png')));
  });

  it('reads every script before it paints, and names a folder given as a file', async () => {
    const missing = await cli('run', join(dir, 'a.js'), join(dir, 'gone.js'), '--out', 'x.png');
    expect(missing).toEqual({
      code: 2,
      out: '',
      err: `paintscript: no such file: ${join(dir, 'gone.js')}\n`,
    });
    expect(await cli('run', dir, '--out', 'x.png')).toEqual({
      code: 2,
      out: '',
      err: `paintscript: ${dir} is a folder, not a file\n`,
    });
    const overFolder = await cli(
      ...['run', join(dir, 'a.js'), '--out', dir, '--width', '120', '--height', '80'],
    );
    expect(overFolder.code).toBe(2);
    expect(overFolder.err).toMatch(/^paintscript: EISDIR/);
  });

  it('refuses flags that would do nothing', async () => {
    for (const flag of ['--journal', '--width', '--views'])
      expect(await cli('replay', join(dir, 'j.jsonl'), '--out', 'x.png', flag, '9')).toMatchObject({
        code: 2,
        err: expect.stringContaining(`replay does not take ${flag}\n`),
      });
    expect(await cli('run', join(dir, 'a.js'), '--out', 'x.png', '--fit', 'contain')).toMatchObject(
      { code: 2, err: expect.stringContaining('--fit needs --reference') },
    );
  });

  it('stops at a script error with the file, line, and column', async () => {
    const r = await cli(
      'run',
      join(dir, 'a.js'),
      join(dir, 'bad.js'),
      '--out',
      join(dir, 'x.png'),
      '--width',
      '120',
      '--height',
      '80',
    );
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      `${join(dir, 'bad.js')}:2:1: stroke(): no brush named "nope"; defined: b`,
    );
  });

  it('explains what is missing or wrong', async () => {
    expect(await cli()).toMatchObject({ code: 2 });
    expect((await cli('run', join(dir, 'a.js'))).err).toContain('run needs --out');
    expect((await cli('run', join(dir, 'a.js'), '--out', 'x.png', '--colour', 'red')).code).toBe(2);
    expect(
      (await cli('run', join(dir, 'a.js'), '--out', 'x.png', '--width', 'wide')).err,
    ).toContain('--width must be a whole number');
    expect((await cli('run', join(dir, 'missing.js'), '--out', 'x.png')).err).toContain(
      'no such file',
    );
    expect((await cli('paint')).err).toContain('unknown command "paint"');
  });
});
