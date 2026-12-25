/// <reference lib="webworker" />
/**
 * @fileoverview A synchronous QuickJS-ng instance for one passage. quickjs-wasi's
 * JS factory is asynchronous, so use the same typed exports of its WASM reactor
 * directly. Only the compiled module survives a run. The instance owns all its
 * memory, including on setup failure, with no file descriptors or external handles.
 * @module script/quickjs
 */

import type { QuickJS } from 'quickjs-wasi';
import type { ScriptRun } from './sandbox.js';

type Exports = ReturnType<QuickJS['_getExports']>;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const unavailable = () => 52; // WASI ENOSYS
/**
 * Guest stack cap. The guest has to reach its own limit, which it reports as a
 * `RangeError`, before its WASM frames use up the host's stack: at 512 KiB, plain
 * recursion overflows Node's default stack and escapes the sandbox as a host error.
 */
const MAX_STACK_BYTES = 256 * 1024;

interface Runtime {
  evaluate: (code: string, filename: string) => number;
  readonly interrupted: boolean;
  property: (value: number, name: string) => string;
  q: Exports;
  read: (value: number) => string;
  readonly rejection: number | undefined;
}

/** Instantiate an isolated runtime. Value pointers never cross instance boundaries. */
export function newRuntime(module: WebAssembly.Module, run: ScriptRun): Runtime {
  let interrupted = false;
  const unhandled = new Map<number, number>();
  const host = new Map(Object.entries(run.host));
  const instance = new WebAssembly.Instance(module, {
    env: {
      host_call: hostCall,
      host_interrupt: () => {
        interrupted ||= run.shouldInterrupt();
        return Number(interrupted);
      },
      host_promise_rejection: trackRejection,
      host_get_timezone_offset: () => 0,
      host_module_load: () => 0,
      host_module_normalize: () => 0,
    },
    wasi_snapshot_preview1: {
      clock_time_get: (_clock: number, _precision: bigint, out: number) => {
        new DataView(q.memory.buffer).setBigUint64(out, 0n, true);
        return 0;
      },
      random_get: (ptr: number, size: number) => {
        new Uint8Array(q.memory.buffer, ptr, size).fill(0);
        return 0;
      },
      fd_close: unavailable,
      fd_fdstat_get: unavailable,
      fd_seek: unavailable,
      fd_write: unavailable,
    },
  });
  const q = instance.exports as WebAssembly.Exports & Exports;
  q._initialize();
  if (q.qjs_init() !== 0) throw new Error('QuickJS failed to initialize');
  q.qjs_set_max_stack_size(MAX_STACK_BYTES);

  const global = q.qjs_get_global();
  const functions = q.qjs_new_object();
  for (const name of host.keys()) {
    const fn = write(name, (ptr, size) => q.qjs_new_host_function(ptr, size, 1));
    set(functions, name, fn);
  }
  set(global, '__host', functions);
  set(global, '__config', write(run.config, q.qjs_new_string));
  q.qjs_free_value(global);

  /**
   * Retain the promise itself, so its identity cannot be recycled and every
   * entry stays charged to the guest heap. Never inspect a reason in the
   * callback: later jobs can still attach handlers.
   */
  function trackRejection(promise: number, reason: number, handled: number) {
    const id = q.qjs_get_value_ptr(promise);
    q.qjs_free_value(reason);
    if (handled) {
      q.qjs_free_value(unhandled.get(id)!);
      unhandled.delete(id);
      q.qjs_free_value(promise);
    } else {
      unhandled.set(id, promise);
    }
  }

  function hostCall(name: number, length: number, _this: number, argc: number, argv: number) {
    const fn = host.get(decode(name, length))!;
    const arg = argc && new DataView(q.memory.buffer).getUint32(argv, true);
    try {
      const out = fn(arg && q.qjs_is_string(arg) ? read(arg) : '');
      return out === undefined ? q.qjs_get_undefined() : write(out, q.qjs_new_string);
    } catch (err) {
      const error = q.qjs_new_error();
      const message = err instanceof Error ? err.message : String(err);
      set(error, 'message', write(message, q.qjs_new_string));
      if (err instanceof Error) set(error, 'name', write(err.name, q.qjs_new_string));
      q.qjs_free_value(q.qjs_throw(error));
      q.qjs_free_value(error);
      return 0;
    }
  }

  function set(object: number, name: string, value: number) {
    // Own data properties bypass guest setters on Error.prototype.
    write(name, (ptr) => q.qjs_define_prop_string(object, ptr, value, 7));
    q.qjs_free_value(value);
  }

  function write(text: string, use: (ptr: number, size: number) => number): number {
    const bytes = encoder.encode(text);
    const ptr = q.wasm_malloc(bytes.length + 1);
    if (!ptr) throw new Error('Could not allocate a QuickJS string buffer');
    const buffer = new Uint8Array(q.memory.buffer);
    buffer.set(bytes, ptr);
    buffer[ptr + bytes.length] = 0;
    const result = use(ptr, bytes.length);
    q.wasm_free(ptr);
    return result;
  }

  function decode(ptr: number, size: number): string {
    return decoder.decode(new Uint8Array(q.memory.buffer, ptr, size));
  }

  function read(value: number): string {
    const size = q.wasm_malloc(4);
    if (!size) throw new Error('Could not allocate a QuickJS string length');
    const ptr = q.qjs_get_string_len(value, size);
    const length = new DataView(q.memory.buffer).getUint32(size, true);
    q.wasm_free(size);
    if (!ptr) return '';
    const text = decode(ptr, length);
    q.qjs_free_cstring(ptr);
    return text;
  }

  return {
    q,
    read,
    get interrupted() {
      return interrupted;
    },
    get rejection() {
      return unhandled.values().next().value;
    },
    evaluate: (code: string, filename: string) =>
      write(filename, (file) =>
        write(code, (source, length) => q.qjs_eval(source, length, file, 0)),
      ),
    property: (value: number, name: string) => {
      const prop = write(name, (ptr) => q.qjs_get_prop_string(value, ptr));
      return q.qjs_is_string(prop) ? read(prop) : '';
    },
  };
}
