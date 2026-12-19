// PLAN §2.1. Chord builds the worker base and supervises IPC, locks, idle
// detection, failed addresses and process groups. Plugins share the public tokens.
import { fileURLToPath } from "node:url";
import * as chord from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createPlugins } from "@earendil-works/chord/plugins";
import { createWorkers } from "@earendil-works/chord/workers";
import * as contracts from "rp-harness/contracts";
import { Cell } from "./supervisor.js";
export function pluginSupervisor(options) {
    const { host, onError } = options;
    const modules = { "@earendil-works/chord": chord, "rp-harness/contracts": contracts };
    const kind = { platform: "node", hostPackages: Object.keys(modules) };
    const plugins = createPlugins({
        roots: options.pluginRoots ?? [], kinds: { server: kind, worker: kind }, onError,
    }, ctx);
    const { SessionKind } = contracts;
    const changes = new Cell({});
    const workers = createWorkers(host, SessionKind, {
        kind: "worker",
        entry: options.workerEntry ?? fileURLToPath(new URL("./session-worker.js", import.meta.url)),
        store: undefined, plugins, onError,
        principal: addr => ({ kind: "worker", session: addr.params.id }),
        authorize: () => true,
        start: addr => options.start(addr.params.id),
        lock: addr => options.catalog.dataDir + "/sessions/" + addr.params.id,
        idleMs: options.idleMs === undefined ? undefined : () => options.idleMs,
    }, ctx);
    let watch;
    function refresh() {
        const status = {};
        for (const [key, state] of Object.entries(workers.state.value)) {
            // Catalog IDs are UUIDs or hashed legacy keys, both unescaped address parts.
            const id = key.slice(SessionKind.kind.length + 1);
            status[id] = state.status === "failed" ? { status: "failed", error: state.error.code ?? "worker_failed" }
                : { status: state.status === "stopping" ? "stopped" : state.status, pid: state.pid, startedAt: state.startedAt };
        }
        changes.set(status);
    }
    return {
        changes, state: () => changes.value,
        async build() {
            const result = await workers.build();
            if (result.kind === "failed")
                throw result.error;
            watch = await workers.state.watch(ctx);
            watch.start(async () => refresh());
        },
        async load(core, context) {
            const report = await plugins.load(host, { kind: "server", core, modules }, context);
            if (report.failed.length)
                throw report.failed[0].error;
        },
        retry: (id, context) => workers.retry(SessionKind({ id }), context),
        stop: (id, context) => workers.stop(SessionKind({ id }), context),
        async close(context) {
            try {
                await workers.close(context);
            }
            finally {
                await watch?.stop();
                plugins.close();
            }
        },
    };
}
//# sourceMappingURL=plugin-supervisor.js.map