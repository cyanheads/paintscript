import { beforeAll, describe, expect, it } from 'vitest';
import {
  type HostFunction,
  loadQuickJS,
  runScript,
  type ScriptRun,
} from '../../src/script/sandbox.js';

let qjs: Awaited<ReturnType<typeof loadQuickJS>>;
beforeAll(async () => {
  qjs = await loadQuickJS();
});

const PRELUDE = `(() => {
  const H = globalThis.__host;
  const C = JSON.parse(globalThis.__config);
  delete globalThis.__host;
  delete globalThis.__config;
  globalThis.echo = (v) => JSON.parse(H.echo(JSON.stringify([v])));
  globalThis.fail = () => H.fail('[]');
  globalThis.config = C;
})();`;

function run(
  code: string,
  extra: Partial<ScriptRun> = {},
  host: Record<string, HostFunction> = {},
) {
  const calls: unknown[] = [];
  const outcome = runScript(qjs, {
    code,
    prelude: PRELUDE,
    config: JSON.stringify({ answer: 42 }),
    memoryBytes: 32 * 1024 * 1024,
    shouldInterrupt: () => false,
    host: {
      echo: (json) => {
        calls.push(JSON.parse(json));
        return JSON.stringify((JSON.parse(json) as unknown[])[0]);
      },
      fail: () => {
        throw new Error('host says no');
      },
      ...host,
    },
    ...extra,
  });
  return { outcome, calls };
}

describe('runScript', () => {
  it('completes a script and passes JSON both ways', () => {
    const { outcome, calls } = run(
      'if (echo({ a: [1, 2] }).a[1] !== 2 || config.answer !== 42) throw new Error("bad")',
    );
    expect(outcome).toEqual({ kind: 'completed' });
    expect(calls).toEqual([[{ a: [1, 2] }]]);
  });

  it('hides the host handles from the script', () => {
    expect(
      run('if (typeof __host !== "undefined" || typeof __config !== "undefined") throw 1').outcome,
    ).toEqual({
      kind: 'completed',
    });
  });

  it('reports an uncaught error at its line and column in the script', () => {
    expect(run('const a = 1;\n\n  null.x;').outcome).toEqual({
      kind: 'error',
      message: expect.stringMatching(/^TypeError: /),
      line: 3,
      column: 3,
    });
  });

  it('locates a host error at the script line that called it', () => {
    expect(run('\n\nfail();').outcome).toEqual({
      kind: 'error',
      message: 'host says no',
      line: 3,
      column: 1,
    });
  });

  it('locates a syntax error', () => {
    const { outcome } = run('const a = 1;\nconst b = ;');
    expect(outcome).toMatchObject({ kind: 'error', line: 2 });
    expect(outcome.kind === 'error' && outcome.message).toMatch(/^SyntaxError: /);
  });

  it('reports a thrown non-error as its value', () => {
    expect(run('throw "plain"').outcome).toEqual({ kind: 'error', message: 'plain' });
  });

  it.each([
    ['12n', '12n'],
    ['undefined', 'undefined'],
    ['null', 'null'],
    ['false', 'false'],
    ['NaN', 'NaN'],
  ])('reports a thrown or rejected %s', (value, message) => {
    const expected = { kind: 'error', message };
    expect(run(`throw ${value}`).outcome).toEqual(expected);
    expect(run(`Promise.reject(${value}); 0`).outcome).toEqual(expected);
  });

  it.each([
    '""',
    'Symbol("reason")',
    'new Error()',
    'Object.create(null)',
    '({ get message() { throw 1 } })',
    'Promise.resolve(42)',
    '({ n: 12n })',
  ])('always gives a diagnostic for throw %s', (value) => {
    expect(run(`throw ${value}`).outcome).toMatchObject({
      kind: 'error',
      message: expect.stringMatching(/\S/),
    });
  });

  it('fails cleanly when even context setup cannot fit the memory budget', () => {
    expect(run('echo(1)', { memoryBytes: 1 })).toEqual({
      outcome: { kind: 'out_of_memory' },
      calls: [],
    });
    expect(run('echo(2)').calls).toEqual([[2]]);
  });

  it('stops a runaway loop with an interrupt the script cannot catch', () => {
    let polls = 0;
    const { outcome } = run('try { while (true) {} } catch (e) {}', {
      shouldInterrupt: () => ++polls > 3,
    });
    expect(outcome).toEqual({ kind: 'interrupted' });
  });

  it('stops at the memory cap', () => {
    const { outcome } = run('const a = []; while (true) a.push(new Array(1e5).fill(1));', {
      memoryBytes: 16 * 1024 * 1024,
    });
    expect(outcome).toEqual({ kind: 'out_of_memory' });
  });

  it.each([
    ['recursion', 'function f(n) { return f(n + 1) + 1; }\nf(0);'],
    ['recursion through host calls', 'function f(n) { echo(n); return f(n + 1) + 1; }\nf(0);'],
    ['a deeply nested source', `const a = ${'['.repeat(20_000)}${']'.repeat(20_000)};`],
    ['a deeply nested argument', 'let a = []; for (let i = 0; i < 1e5; i++) a = [a];\necho(a);'],
    ['a deeply nested string', 'let a = []; for (let i = 0; i < 1e5; i++) a = [a];\nString(a);'],
    ['JSON.parse', 'JSON.parse("[".repeat(1e5) + "]".repeat(1e5));'],
  ])('reports a stack overflow from %s as a script error, not a host crash', (_, code) => {
    expect(run(code).outcome).toMatchObject({
      kind: 'error',
      message: expect.stringMatching(/^RangeError/),
    });
  });

  it('runs into its own stack limit before the host does, so the error has a line', () => {
    expect(run('0;\nfunction f(n) { return f(n + 1) + 1; }\nf(0);').outcome).toMatchObject({
      message: expect.stringMatching(/^RangeError/),
      line: 2,
    });
  });

  it('finishes async work and reports its rejection', () => {
    expect(run('(async () => { await 1; echo(1); })()').calls).toEqual([[1]]);
    expect(run('(async () => { await 1;\n throw new Error("late"); })()').outcome).toMatchObject({
      kind: 'error',
      message: 'late',
      line: 2,
    });
  });

  it.each([
    'Promise.reject(new Error("late")); echo(1)',
    '(async () => { await 1; throw new Error("late") })(); echo(1)',
    'Promise.resolve().then(() => { throw new Error("late") }); echo(1)',
    'const p = Promise.reject(new Error("late")); p.then(() => 0); echo(1)',
  ])('reports a rejection hidden by a later statement in %s', (code) => {
    const { calls, outcome } = run(code);
    expect(calls).toEqual([[1]]);
    expect(outcome).toMatchObject({ kind: 'error', message: 'late', line: 1 });
  });

  it('allows handlers attached in a later job, without losing unrelated rejections', () => {
    const caught = 'const p = Promise.reject(1); Promise.resolve().then(() => p.catch(echo));';
    expect(run(caught)).toEqual({ outcome: { kind: 'completed' }, calls: [[1]] });
    expect(run(`${caught} Promise.reject(2); 0`).outcome).toEqual({ kind: 'error', message: '2' });
    expect(run('(async () => { try { await Promise.reject(3) } catch {} })()').outcome).toEqual({
      kind: 'completed',
    });
  });

  it('rejects a pending completion promise once the last job has run', () => {
    expect(run('(async () => { await 1; await new Promise(() => {}) })()').outcome).toEqual({
      kind: 'error',
      message: expect.stringMatching(/pending/i),
    });
    expect(run('new Promise(resolve => Promise.resolve().then(resolve))').outcome).toEqual({
      kind: 'completed',
    });
  });

  it('starts every run from a fresh global scope', () => {
    expect(run('globalThis.leak = 1').outcome.kind).toBe('completed');
    expect(run('if (typeof leak !== "undefined") throw new Error("leaked")').outcome).toEqual({
      kind: 'completed',
    });
  });
});
