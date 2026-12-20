// PLAN §§2.1,6, 2.1.1.10. Prebuilt worker process over V8 IPC (zero large env blobs, zero processLock).
// Connects each session's Chord Host BEFORE opening PostgresStorage so heartbeats stay alive immediately.
import { createHost } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/chord/context";
import { SessionKind } from "rp-harness/contracts";
import { openSessionWorker } from "./session-runtime.js";
import { createMuxLink, formatChordError, } from "./supervisor.js";
function send(msg) {
    if (!process.connected)
        return;
    try {
        process.send(msg, () => { });
    }
    catch { /* channel closed */ }
}
async function runPrebuiltWorker() {
    const rootController = new AbortController();
    const shutdownDone = Promise.withResolvers();
    const stopAll = () => {
        if (!rootController.signal.aborted) {
            rootController.abort();
            shutdownDone.resolve();
        }
    };
    process.once("disconnect", stopAll);
    process.once("SIGTERM", stopAll);
    process.once("SIGINT", stopAll);
    const sessions = new Map();
    let openingCount = 0;
    let lastIdle;
    function reportIdle() {
        if (rootController.signal.aborted)
            return;
        let active = openingCount;
        for (const s of sessions.values()) {
            const { references, jobs, calls, lingering } = s.host.activity.value;
            active += s.busyTasks + references + jobs + calls + lingering;
        }
        const idle = active === 0;
        if (lastIdle !== idle) {
            lastIdle = idle;
            send({ kind: "idle", idle });
        }
    }
    async function closeSession(channelId, error) {
        const entry = sessions.get(channelId);
        if (!entry || entry.closed)
            return;
        entry.closed = true;
        sessions.delete(channelId);
        entry.controller.abort();
        try {
            await entry.stopActivityWatch?.();
        }
        catch { /* ignore */ }
        try {
            await entry.stopBusyWatch?.();
        }
        catch { /* ignore */ }
        try {
            await entry.host.close(ctx);
        }
        catch { /* ignore */ }
        try {
            await entry.closeRuntime?.();
        }
        catch { /* ignore */ }
        entry.endLink();
        send({ kind: "closed", channelId, ...(error ? { error } : {}) });
        reportIdle();
    }
    function handleOpen(channelId, start) {
        if (rootController.signal.aborted)
            return;
        openingCount++;
        reportIdle();
        const sessionController = new AbortController();
        const sessionCtx = withAbortSignal(AbortSignal.any([rootController.signal, sessionController.signal]), ctx);
        const mux = createMuxLink(bytes => send({ kind: "frame", channelId, bytes }), () => { void closeSession(channelId); });
        const host = createHost({
            address: SessionKind({ id: start.id }),
            principal: { kind: "worker", session: start.id },
            compression: nodeCompression,
            onError() { },
        });
        const entry = {
            channelId,
            sessionId: start.id,
            host,
            controller: sessionController,
            deliver: mux.deliver,
            endLink: mux.end,
            busyTasks: 0,
            closed: false,
        };
        sessions.set(channelId, entry);
        // Connect Chord IMMEDIATELY before opening storage so hello + heartbeats stay alive.
        host.connect(mux.link, { principal: { kind: "server" }, trusted: true }, sessionCtx);
        void (async () => {
            try {
                const runtime = await openSessionWorker(start, sessionCtx, { getHost: () => host });
                entry.closeRuntime = () => runtime.close(ctx);
                if (entry.closed || sessionCtx.abortSignal?.aborted) {
                    await runtime.close(ctx);
                    return;
                }
                const sent = await host.load([{ name: "rph.worker", facet: runtime.facet }], sessionCtx);
                if (sent.failed.length)
                    throw sent.failed[0].error;
                await runtime.readyGuidance(sessionCtx);
                runtime.resume();
                const busyWatch = await runtime.busy.watch(sessionCtx);
                entry.busyTasks = runtime.busy.value.tasks;
                busyWatch.start(async () => {
                    entry.busyTasks = runtime.busy.value.tasks;
                    reportIdle();
                });
                entry.stopBusyWatch = () => busyWatch.stop();
                const watch = await host.activity.watch(sessionCtx);
                watch.start(async () => reportIdle());
                entry.stopActivityWatch = () => watch.stop();
            }
            catch (error) {
                if (!entry.closed)
                    await closeSession(channelId, formatChordError(error));
            }
            finally {
                openingCount = Math.max(0, openingCount - 1);
                reportIdle();
            }
        })();
    }
    process.on("message", (raw) => {
        const msg = raw;
        if (!msg || typeof msg !== "object" || typeof msg.kind !== "string")
            return;
        if (msg.kind === "shutdown") {
            stopAll();
            return;
        }
        if (msg.kind === "open") {
            handleOpen(msg.channelId, msg.start);
            return;
        }
        if (msg.kind === "frame") {
            const entry = sessions.get(msg.channelId);
            if (entry && msg.bytes instanceof Uint8Array)
                entry.deliver(msg.bytes);
            return;
        }
        if (msg.kind === "close") {
            void closeSession(msg.channelId);
        }
    });
    await shutdownDone.promise;
    await Promise.allSettled([...sessions.keys()].map(ch => closeSession(ch)));
}
await runPrebuiltWorker();
process.exit(0);
//# sourceMappingURL=prebuilt-worker-entry.js.map