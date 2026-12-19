// CONTRACT §5.1. Pi Codemode's remote sandbox owns the deterministic VM
// protocol. A worker keeps its CPU budget independent of the session loop.
import { Worker } from "node:worker_threads";
import { DEFAULT_INTERRUPT_BUDGET, loadQuickJSWasm, RemoteCodemodeSandbox } from "@earendil-works/pi-codemode";
export function workerSandbox(options = {}) {
    let worker;
    let closed = false;
    const interrupt = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    const interruptBudget = options.maxInterruptOps ?? DEFAULT_INTERRUPT_BUDGET;
    const memoryLimitBytes = options.memoryLimitBytes ?? 33_554_432;
    if (!Number.isSafeInteger(interruptBudget) || interruptBudget < 1 ||
        !Number.isSafeInteger(memoryLimitBytes) || memoryLimitBytes < 1)
        throw new RangeError("codemode_limits");
    const sandbox = new RemoteCodemodeSandbox({
        memoryLimitBytes, interruptBudget,
        remote: () => ({
            async execute(request, exchange) {
                const wasm = await (options.wasm ?? loadQuickJSWasm());
                if (closed)
                    return;
                const url = options.workerUrl ??
                    new URL(import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js", import.meta.url);
                const release = options.acquireWorker?.();
                let thread;
                try {
                    // Keep Pi's worker wire shape for hosts supplying their own
                    // entry. The bundled worker also accepts the interrupt budget.
                    thread = worker = new Worker(url, { workerData: {
                            ...request.data, wasm, interrupt, interruptBudget: request.interruptBudget,
                        } });
                }
                catch (error) {
                    release?.();
                    throw error;
                }
                const exited = new Promise(resolve => thread.once("exit", () => { release?.(); resolve(); }));
                await new Promise((resolve, reject) => {
                    thread.once("error", reject);
                    thread.on("message", (message) => {
                        if ("watch:import" in message || "watch:require" in message)
                            return;
                        void exchange([message]).then(reply => {
                            if (!closed && reply?.type === "result")
                                thread.postMessage(reply);
                        }).catch(reject);
                    });
                    void exited.then(resolve);
                    options.onWorkerStarted?.(exited);
                });
            },
        }),
    });
    return {
        sandbox,
        async close() {
            closed = true;
            Atomics.store(new Int32Array(interrupt), 0, 1);
            await sandbox.close();
            if (worker) {
                void worker.terminate().catch(() => undefined);
                worker.unref();
            }
        },
    };
}
//# sourceMappingURL=sandbox.js.map