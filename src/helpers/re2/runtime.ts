// CONTRACT §§1.3, 5.3. Pi has no RE2 loader. Share a single instance per
// isolate, resolving the worker asset only when a server first needs it.
import { bindings, type Match } from "./embind.ts";

export interface InitLinearRegexWasmOptions {
  readonly wasmUrl?: string;
  readonly wasmBinary?: Uint8Array | ArrayBuffer;
}

export interface Program {
  readonly source: string;
  readonly ignoreCase: boolean;
  readonly multiline: boolean;
  readonly dotAll: boolean;
}

type Runtime = ReturnType<ReturnType<typeof bindings>["connect"]>;
type Handle = Exclude<ReturnType<Runtime["compile"]>, string>;
let runtime: Runtime | undefined;
let module: WebAssembly.Module | undefined;
let pending: Promise<void> | undefined;

function serverModule(): WebAssembly.Module {
  const get = globalThis.process?.getBuiltinModule;
  if (!get) throw new Error("Call initLinearRegexWasm before compiling in a browser");
  const fs = get("node:fs");
  // Unbundled helpers, flattened helpers, server bundle and worker bundle.
  const candidates = [
    new URL("../../workers/re2.wasm", import.meta.url),
    new URL("../workers/re2.wasm", import.meta.url),
    new URL("./workers/re2.wasm", import.meta.url),
    new URL("./re2.wasm", import.meta.url),
  ];
  const file = candidates.find(path => fs.existsSync(path)) ??
    get("node:module").createRequire(import.meta.url).resolve("re2-wasm/build/wasm/re2.wasm");
  return new WebAssembly.Module(fs.readFileSync(file));
}

function engine() {
  if (!runtime) {
    const host = bindings();
    const binary = module ?? serverModule();
    runtime = host.connect(new WebAssembly.Instance(binary, host.imports));
    module = binary;
  }
  return runtime;
}

async function load({ wasmUrl, wasmBinary }: InitLinearRegexWasmOptions) {
  if (wasmBinary === undefined && wasmUrl === undefined && typeof globalThis.process?.getBuiltinModule === "function") {
    engine();
    return;
  }
  const host = bindings();
  const response = wasmBinary === undefined ? await fetch(wasmUrl ?? "/ui/re2.wasm") : undefined;
  if (response && !response.ok) throw new Error("RE2 WASM fetch failed: " + response.status);
  const streaming = response && typeof WebAssembly.instantiateStreaming === "function" &&
    response.headers.get("content-type")?.toLowerCase() === "application/wasm";
  const result = streaming
    ? await WebAssembly.instantiateStreaming(response, host.imports)
    : await WebAssembly.instantiate(response ? await response.arrayBuffer() : new Uint8Array(wasmBinary!), host.imports);
  runtime = host.connect(result.instance);
  module = result.module;
}

/** Browser callers await initialization once. A failed fetch can be retried. */
export function initLinearRegexWasm(options: InitLinearRegexWasmOptions = {}): Promise<void> {
  if (runtime) return Promise.resolve();
  return pending ??= load(options).finally(() => { pending = undefined; });
}

// WASM's fixed heap cannot rely on JS finalization to release shared_ptrs.
// Eviction releases the native handle deterministically. The immutable program
// can be used again without keeping an unbounded collection of native DFAs.
const handles = new Map<Program, Handle>();
function acquire(program: Program) {
  const cached = handles.get(program);
  if (cached) {
    handles.delete(program);
    handles.set(program, cached);
    return cached;
  }
  if (handles.size >= 32) {
    const oldest = handles.keys().next().value!;
    handles.get(oldest)!.dispose();
    handles.delete(oldest);
  }
  const handle = engine().compile(program.source, program.ignoreCase, program.multiline, program.dotAll);
  if (typeof handle !== "string") handles.set(program, handle);
  return handle;
}

function resetAfterTrap(error: unknown): never {
  // A thrown WASM call can unwind without releasing its C++ stack or locks.
  handles.clear();
  runtime = undefined;
  throw error;
}

export function compile(program: Program): string | undefined {
  if (!runtime && pending) throw new Error("Await initLinearRegexWasm before compiling");
  try {
    const handle = acquire(program);
    return typeof handle === "string" ? handle : undefined;
  } catch (error) {
    resetAfterTrap(error);
  }
}

export function scan(program: Program, input: string, length: number, captures: boolean,
  visit: (next: (byteOffset: number) => Match) => void) {
  try {
    const handle = acquire(program);
    if (typeof handle === "string") throw new Error(handle);
    engine().scan(handle.self, input, length, captures, visit);
  } catch (error) {
    resetAfterTrap(error);
  }
}
