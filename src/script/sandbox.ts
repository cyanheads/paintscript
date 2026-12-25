/**
 * @fileoverview Runs one script in a fresh QuickJS-ng (WebAssembly) runtime: no I/O,
 * no timers, a memory cap, a stack cap, and an interrupt the caller polls while the
 * script runs. Host functions cross the boundary as JSON strings, and an uncaught
 * error comes back with its line and column in the script's own source.
 * @module script/sandbox
 */

import { readFile } from 'node:fs/promises';
import { newRuntime } from './quickjs.js';

let compiled: Promise<WebAssembly.Module> | undefined;

/** Load and compile the interpreter once, outside the passage's time budget. */
export function loadQuickJS(): Promise<WebAssembly.Module> {
  compiled ??= readFile(new URL(import.meta.resolve('quickjs-wasi/quickjs.wasm'))).then((bytes) =>
    WebAssembly.compile(bytes),
  );
  return compiled;
}

/** A host function: one JSON array of arguments in, a JSON value (or nothing) out. May throw. */
export type HostFunction = (argsJson: string) => string | undefined;

/** One script run. */
export interface ScriptRun {
  /** The script. */
  code: string;
  /** Exposed to the prelude as `globalThis.__config`, a JSON string. */
  config: string;
  /** Exposed to the prelude as the functions of `globalThis.__host`. */
  host: Readonly<Record<string, HostFunction>>;
  /** Guest heap cap in bytes. */
  memoryBytes: number;
  /** Source evaluated before the script, in the same global scope. */
  prelude: string;
  /** Polled while the script runs; returning true stops it with an error it cannot catch. */
  shouldInterrupt: () => boolean;
}

/** How a script run ended. */
export type ScriptOutcome =
  | { kind: 'completed' }
  | { column?: number; kind: 'error'; line?: number; message: string }
  | { kind: 'interrupted' }
  | { kind: 'out_of_memory' };

/** The outcome when the stack runs out on the host's side of the boundary, in the words the guest uses for its own. */
export const STACK_OVERFLOW: ScriptOutcome = {
  kind: 'error',
  message: 'RangeError: Maximum call stack size exceeded',
};

/** Whether `err` is the host's own stack running out. */
export function isStackOverflow(err: unknown): boolean {
  return err instanceof RangeError && /call stack/i.test(err.message);
}

/** Run a script to completion, an uncaught error, an interrupt, or the memory cap. */
export function runScript(module: WebAssembly.Module, run: ScriptRun): ScriptOutcome {
  try {
    return execute(newRuntime(module, run), run);
  } catch (err) {
    /**
     * A caller already deep in its own stack can run out before the guest reaches its
     * cap. The overflow unwinds the WASM frames mid-operation, so the instance is
     * unusable, but it belongs to this run alone and is dropped with it.
     */
    if (isStackOverflow(err)) return STACK_OVERFLOW;
    throw err;
  }
}

function execute(vm: ReturnType<typeof newRuntime>, run: ScriptRun): ScriptOutcome {
  const { q } = vm;
  if (run.memoryBytes <= q.qjs_get_allocated_size()) return { kind: 'out_of_memory' };
  q.qjs_set_memory_limit(Math.min(run.memoryBytes, 0xffffffff));
  const prelude = vm.evaluate(run.prelude, 'prelude.js');
  if (q.qjs_is_exception(prelude)) {
    const problem = failure(vm, q.qjs_get_exception());
    if (problem.kind === 'out_of_memory') return problem;
    throw new Error(`prelude failed: ${JSON.stringify(problem)}`);
  }
  q.qjs_free_value(prelude);

  q.qjs_set_promise_rejection_handler(1);
  q.qjs_set_interrupt_handler(1);
  const result = vm.evaluate(run.code, 'passage.js');
  if (q.qjs_is_exception(result)) return failure(vm, q.qjs_get_exception());
  while (q.qjs_is_job_pending()) {
    if (q.qjs_execute_pending_job() < 0) return failure(vm, q.qjs_get_exception());
    if (vm.interrupted) return { kind: 'interrupted' };
  }

  // A handler can be attached by the very last job. Check only after draining.
  const state = q.qjs_is_promise(result) ? q.qjs_promise_state(result) : undefined;
  if (state === 2) return failure(vm, q.qjs_promise_result(result));
  const rejection = vm.rejection;
  if (rejection !== undefined) return failure(vm, q.qjs_promise_result(rejection));
  if (state === 0) {
    return {
      kind: 'error',
      message: 'The passage returned a pending promise with no jobs left to settle it.',
    };
  }
  return vm.interrupted ? { kind: 'interrupted' } : { kind: 'completed' };
}

/** Read only the diagnostic fields. Serializing a thrown value can itself throw. */
function failure(vm: ReturnType<typeof newRuntime>, error: number): ScriptOutcome {
  if (vm.interrupted) return { kind: 'interrupted' };
  const { q } = vm;
  if (!q.qjs_is_object(error)) {
    if (q.qjs_is_symbol(error)) return { kind: 'error', message: 'Thrown symbol' };
    const text = vm.read(error);
    return {
      kind: 'error',
      message: q.qjs_is_big_int(error) ? `${text}n` : text.trim() ? text : JSON.stringify(text),
    };
  }
  const name = vm.property(error, 'name');
  const message = vm.property(error, 'message');
  if (name === 'InternalError' && message === 'out of memory') return { kind: 'out_of_memory' };
  const at = /passage\.js:(\d+):(\d+)/.exec(vm.property(error, 'stack'));
  if (vm.interrupted) return { kind: 'interrupted' };
  const typed = name && name !== 'Error' && name !== 'PaintscriptError';
  const text = typed && message.trim() ? `${name}: ${message}` : message;
  return {
    kind: 'error',
    message: text.trim() ? text : name.trim() || 'Thrown object',
    ...(at ? { line: Number(at[1]), column: Number(at[2]) } : {}),
  };
}
