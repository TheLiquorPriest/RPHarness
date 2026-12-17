// PLAN §2.1. Chord's createWorkers builds its base with esbuild. A shipped pair
// already has that base, so use Host.route and a TellingLink over detached V8 IPC.
import { fork, type ChildProcess } from "node:child_process";
import { access } from "node:fs/promises";
import { ipcLink, TellingLink, type RouteHandle } from "@earendil-works/chord";
import type { Context } from "@earendil-works/chord/context";
import { SessionKind, type WorkerStatusRecord } from "rp-harness/contracts";
import { Cell, type SupervisorOptions, type WorkerMap, type WorkerSupervisor } from "./supervisor.ts";

function reap(child: ChildProcess) {
  if (!child.pid || child.pid <= 1) return;
  try { process.kill(-child.pid, "SIGKILL"); }
  catch { if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL"); }
}

type Run = {
  child: ChildProcess;
  exited: Promise<void>;
  stopping: boolean;
  idle?: ReturnType<typeof setTimeout>;
  grace?: ReturnType<typeof setTimeout>;
};

export function prebuiltSupervisor(options: SupervisorOptions, ctx: Context): WorkerSupervisor {
  const { host, workerBundlePath, idleMs = 300000 } = options;
  if (!workerBundlePath) throw new Error("worker_bundle_required");
  const entry = workerBundlePath;
  const changes = new Cell<WorkerMap>({});
  const runs = new Map<string, Run>();
  const starting = new Map<string, Promise<unknown>>();
  let closing = false;
  const publish = (id: string, state: WorkerStatusRecord) => {
    const next = { ...changes.value, [id]: state };
    // Only active and failed workers belong to the live health projection.
    if (state.status === "stopped") delete next[id];
    changes.set(next);
  };

  const route: RouteHandle<typeof SessionKind> = host.route(SessionKind, {
    authorize: () => true,
    async resolve({ params: { id } }) {
      const pending = start(id);
      starting.set(id, pending);
      try { return await pending; }
      finally { starting.delete(id); }
    },
  }, ctx);

  async function start(id: string) {
    // Chord may resolve again as soon as the link drops, before OS exit.
    await runs.get(id)?.exited;
    if (closing || changes.value[id]?.status === "failed") throw new Error("worker_unavailable");
    const start = await options.start(id);
    if (closing) throw new Error("daemon_closed");
    const child = fork(entry, [], {
      execArgv: [], detached: true, serialization: "advanced", stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, RPH_START: JSON.stringify(start) },
    });
    child.stdout?.resume();
    child.stderr?.resume();
    const { pid } = child;
    const startedAt = Date.now();
    publish(id, { status: "starting", pid, startedAt });
    const { promise: exited, resolve } = Promise.withResolvers<void>();
    const run: Run = { child, exited, stopping: false };
    runs.set(id, run);
    function lost() {
      if (!run.stopping) reap(child);
    }
    const link = new TellingLink(ipcLink(child), { linkLost: lost, linkClosed: lost });
    const ended = (error: string) => {
      if (runs.get(id) !== run) return;
      clearTimeout(run.idle);
      clearTimeout(run.grace);
      reap(child);
      runs.delete(id);
      publish(id, run.stopping ? { status: "stopped" } : { status: "failed", error, pid, startedAt });
      link.end();
      resolve();
    };
    child.once("exit", (code, signal) => ended(signal ?? "exit_" + code));
    child.on("error", error => {
      options.onError(error);
      if (!child.pid) ended("spawn_failed");
    });
    child.on("message", (message: { kind?: string; idle?: boolean }) => {
      if (message?.kind !== "idle" || run.stopping) return;
      clearTimeout(run.idle);
      if (message.idle) run.idle = setTimeout(() => void shutdown(run), idleMs);
    });
    return {
      link, principal: { kind: "worker", session: id }, trusted: true,
      opened() {
        if (runs.get(id) === run && !run.stopping) publish(id, { status: "running", pid, startedAt });
      },
      refused() { void shutdown(run); },
    };
  }

  function shutdown(run: Run) {
    if (!run.stopping) {
      run.stopping = true;
      // Stop accepting activity flips while the worker drains its Pi commits.
      clearTimeout(run.idle);
      run.grace = setTimeout(() => reap(run.child), 3000);
      if (run.child.connected) {
        try { run.child.send({ kind: "shutdown" }, () => {}); } catch { reap(run.child); }
      }
    }
    return run.exited;
  }

  return {
    changes, state: () => changes.value,
    async build() { await access(entry); },
    async load(core, context) {
      const report = await host.load(core, context);
      if (report.failed.length) throw report.failed[0].error;
    },
    async retry(id) {
      if (changes.value[id]?.status === "failed") publish(id, { status: "stopped" });
      route.retry(SessionKind({ id }));
    },
    async stop(id) {
      route.suspend(SessionKind({ id }));
      await starting.get(id)?.catch(() => {});
      const run = runs.get(id);
      if (run) await shutdown(run);
      else publish(id, { status: "stopped" });
    },
    async close() {
      closing = true;
      await Promise.allSettled(starting.values());
      await Promise.all([...runs.values()].map(shutdown));
    },
  };
}
