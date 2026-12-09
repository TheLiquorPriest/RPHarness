// The one sandbox of the harness that runs agents' scripts in code mode (4.96): Pi's own
// (`CodemodeSandbox`, `@earendil-works/pi-codemode`), a fresh worker thread and QuickJS VM for each
// script, made at the first script and closed with the harness. A script reaches nothing but the
// calls its agent's tools and models answer: no file, no network, no process, no timer.
//
// A bundle has no package to resolve, so QuickJS's WebAssembly and the worker's file are found as the
// picture processor's are (`images.ts`): at the places the host gives (`CreateHarnessOptions.codemode`:
// `module`, `quickjs-wasi`'s `quickjs.wasm`; `worker`, the file the host built from
// `@earendil-works/pi-codemode/worker`), each a path, relative to the built file where it is not whole;
// else where the installed packages resolve them, which Pi does itself.
//
// The values a script runs under (its heap, what it may print and keep) are given with each script,
// not to the sandbox, so that a script taken up after a restart runs under the values it began with.
import { CodemodeSandbox, loadQuickJSWasm } from "@earendil-works/pi-codemode";
import { fromBundle } from "./images";

/** Where QuickJS's module and the worker file for scripts lie, as a host's build placed them: each a path, or one relative to the built file. */
export interface ScriptPlaces {
  module?: string;
  worker?: string;
}
/** The harness's sandbox for scripts, made at its first use. */
export class Scripts {
  readonly #places: ScriptPlaces;
  #sandbox: CodemodeSandbox | undefined;
  #closed = false;

  /** `places`: where the host's build put QuickJS's module and the worker's file (`CreateHarnessOptions.codemode`). */
  constructor(places: ScriptPlaces = {}) {
    this.#places = places;
  }

  /** The sandbox every script of the harness runs in; none once the harness is closed. */
  sandbox(): CodemodeSandbox | undefined {
    if (this.#closed) return undefined;
    const { module, worker } = this.#places;
    this.#sandbox ??= new CodemodeSandbox({
      // A script's deadline is its own, given as it starts; the sandbox's own default (five minutes) is for `execute`, which no script of the harness runs by.
      timeoutMs: Number.POSITIVE_INFINITY,
      ...(module !== undefined ? { wasm: loadQuickJSWasm(fromBundle(module)) } : {}),
      ...(worker !== undefined ? { workerUrl: fromBundle(worker) } : {}),
    });
    return this.#sandbox;
  }

  /** Ends every script still running (each ends as aborted, its worker asked to stop) and makes no more. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.#sandbox?.close();
  }
}
