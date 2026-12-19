// PLAN §§2.1, 2.1.1.10. Prebuilt worker supervisor over detached V8 IPC.
// Delivers Start payloads over V8 IPC (never process env, avoiding Linux 128 KiB E2BIG)
// with one isolated worker per session over PostgreSQL MVCC (zero file locks or dbPath contention).
import { fork } from "node:child_process";
import { access } from "node:fs/promises";
import { TellingLink } from "@earendil-works/chord";
import { SessionKind } from "rp-harness/contracts";
import { Cell, createMuxLink, } from "./supervisor.js";
function reap(child) {
    if (!child.pid || child.pid <= 1)
        return;
    try {
        process.kill(-child.pid, "SIGKILL");
    }
    catch {
        if (child.exitCode === null && !child.signalCode)
            child.kill("SIGKILL");
    }
}
export function prebuiltSupervisor(options, ctx) {
    const { host, workerBundlePath, idleMs = 300000 } = options;
    if (!workerBundlePath)
        throw new Error("worker_bundle_required");
    const entry = workerBundlePath;
    const changes = new Cell({});
    const processes = new Map();
    const bySession = new Map();
    const starting = new Map();
    let nextChannel = 1;
    let closing = false;
    const publish = (id, state) => {
        const next = { ...changes.value, [id]: state };
        if (state.status === "stopped")
            delete next[id];
        changes.set(next);
    };
    const sendMsg = (child, msg) => {
        if (!child.connected)
            return false;
        try {
            child.send(msg, () => { });
            return true;
        }
        catch {
            return false;
        }
    };
    function spawnProcess(sessionKey) {
        const child = fork(entry, ["--prebuilt"], {
            execArgv: [],
            detached: true,
            serialization: "advanced",
            stdio: ["ignore", "pipe", "pipe", "ipc"],
            env: { ...process.env },
        });
        child.stdout?.resume();
        child.stderr?.resume();
        const startedAt = Date.now();
        const { promise: exited, resolve } = Promise.withResolvers();
        const proc = {
            sessionKey,
            child,
            pid: child.pid,
            startedAt,
            exited,
            stopping: false,
            channels: new Map(),
        };
        processes.set(sessionKey, proc);
        const ended = (error) => {
            if (processes.get(sessionKey) !== proc)
                return;
            clearTimeout(proc.idle);
            clearTimeout(proc.grace);
            reap(child);
            processes.delete(sessionKey);
            for (const ch of [...proc.channels.values()]) {
                proc.channels.delete(ch.channelId);
                if (bySession.get(ch.sessionId) === ch)
                    bySession.delete(ch.sessionId);
                publish(ch.sessionId, ch.stopping || proc.stopping
                    ? { status: "stopped" }
                    : { status: "failed", error, pid: proc.pid, startedAt: proc.startedAt });
                ch.end();
                ch.resolveClosed();
            }
            resolve();
        };
        child.once("exit", (code, signal) => ended(signal ?? "exit_" + code));
        child.on("error", error => {
            options.onError(error);
            if (!child.pid)
                ended("spawn_failed");
        });
        child.on("message", (raw) => {
            const msg = raw;
            if (!msg || typeof msg !== "object" || typeof msg.kind !== "string")
                return;
            if (msg.kind === "frame") {
                const ch = proc.channels.get(msg.channelId);
                if (ch && msg.bytes instanceof Uint8Array)
                    ch.deliver(msg.bytes);
                return;
            }
            if (msg.kind === "closed") {
                const ch = proc.channels.get(msg.channelId);
                if (!ch)
                    return;
                proc.channels.delete(msg.channelId);
                if (bySession.get(ch.sessionId) === ch)
                    bySession.delete(ch.sessionId);
                publish(ch.sessionId, ch.stopping || proc.stopping || !msg.error
                    ? { status: "stopped" }
                    : { status: "failed", error: msg.error, pid: proc.pid, startedAt: proc.startedAt });
                ch.end();
                ch.resolveClosed();
                return;
            }
            if (msg.kind === "idle") {
                if (proc.stopping)
                    return;
                clearTimeout(proc.idle);
                if (msg.idle)
                    proc.idle = setTimeout(() => void shutdownProcess(proc), idleMs);
            }
        });
        return proc;
    }
    function shutdownProcess(proc) {
        if (!proc.stopping) {
            proc.stopping = true;
            clearTimeout(proc.idle);
            proc.grace = setTimeout(() => reap(proc.child), 3000);
            if (!sendMsg(proc.child, { kind: "shutdown" }))
                reap(proc.child);
        }
        return proc.exited;
    }
    async function closeChannel(ch) {
        if (!ch.stopping) {
            ch.stopping = true;
            clearTimeout(ch.proc.idle);
            const isLast = ch.proc.channels.size <= 1 && ch.proc.channels.has(ch.channelId);
            if (isLast) {
                await shutdownProcess(ch.proc);
                return;
            }
            if (!sendMsg(ch.proc.child, { kind: "close", channelId: ch.channelId })) {
                await shutdownProcess(ch.proc);
                return;
            }
        }
        await Promise.race([ch.closed, ch.proc.exited]);
    }
    const route = host.route(SessionKind, {
        authorize: () => true,
        async resolve({ params: { id } }) {
            const pending = start(id);
            starting.set(id, pending);
            try {
                return await pending;
            }
            finally {
                starting.delete(id);
            }
        },
    }, ctx);
    async function start(id) {
        const prev = bySession.get(id);
        if (prev)
            await prev.closed;
        if (closing || changes.value[id]?.status === "failed")
            throw new Error("worker_unavailable");
        const info = await options.start(id);
        if (closing)
            throw new Error("daemon_closed");
        const sessionKey = info.id;
        let proc = processes.get(sessionKey);
        while (proc?.stopping) {
            await proc.exited;
            if (closing)
                throw new Error("daemon_closed");
            proc = processes.get(sessionKey);
        }
        if (!proc)
            proc = spawnProcess(sessionKey);
        clearTimeout(proc.idle);
        const channelId = `ch-${nextChannel++}-${id}`;
        const { promise: closed, resolve: resolveClosed } = Promise.withResolvers();
        let ch;
        const mux = createMuxLink(bytes => {
            if (!sendMsg(proc.child, { kind: "frame", channelId, bytes }))
                mux.end();
        }, () => {
            if (!ch.stopping && !proc.stopping) {
                sendMsg(proc.child, { kind: "close", channelId });
            }
        });
        const lost = () => {
            if (!ch.stopping && !proc.stopping) {
                if (proc.channels.size <= 1)
                    reap(proc.child);
                else
                    sendMsg(proc.child, { kind: "close", channelId });
            }
        };
        const telling = new TellingLink(mux.link, { linkLost: lost, linkClosed: lost });
        ch = {
            sessionId: id,
            channelId,
            proc,
            deliver: mux.deliver,
            end: () => {
                telling.end();
                mux.end();
            },
            stopping: false,
            closed,
            resolveClosed,
        };
        proc.channels.set(channelId, ch);
        bySession.set(id, ch);
        publish(id, { status: "starting", pid: proc.pid, startedAt: proc.startedAt });
        if (!sendMsg(proc.child, { kind: "open", channelId, start: info })) {
            proc.channels.delete(channelId);
            if (bySession.get(id) === ch)
                bySession.delete(id);
            ch.end();
            ch.resolveClosed();
            throw new Error("worker_ipc_send_failed");
        }
        return {
            link: telling,
            principal: { kind: "worker", session: id },
            trusted: true,
            opened() {
                if (bySession.get(id) === ch && !ch.stopping && !proc.stopping) {
                    publish(id, { status: "running", pid: proc.pid, startedAt: proc.startedAt });
                }
            },
            refused() { void closeChannel(ch); },
        };
    }
    return {
        changes,
        state: () => changes.value,
        async build() { await access(entry); },
        async load(core, context) {
            const report = await host.load(core, context);
            if (report.failed.length)
                throw report.failed[0].error;
        },
        async retry(id) {
            if (changes.value[id]?.status === "failed")
                publish(id, { status: "stopped" });
            route.retry(SessionKind({ id }));
        },
        async stop(id) {
            route.suspend(SessionKind({ id }));
            await starting.get(id)?.catch(() => { });
            const ch = bySession.get(id);
            if (ch)
                await closeChannel(ch);
            else
                publish(id, { status: "stopped" });
        },
        async close() {
            closing = true;
            await Promise.allSettled(starting.values());
            await Promise.all([...processes.values()].map(shutdownProcess));
        },
    };
}
//# sourceMappingURL=prebuilt-supervisor.js.map