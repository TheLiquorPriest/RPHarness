// PLAN §§2.1,6. The shipped worker holds Chord's process lock for the whole
// Pi lifetime. IPC attaches before opening storage so early holds cannot be lost.
import { createHost, ipcLink, type Principal } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/chord/context";
import { processLock } from "@earendil-works/chord/workers/child";
import { SessionKind } from "rp-harness/contracts";
import { discoverChild } from "../migrate/discover.ts";
import { openSessionWorker } from "./session-runtime.ts";
import type { Start } from "./supervisor.ts";

async function run(start: Start) {
  const parent = ipcLink(process as import("@earendil-works/chord").IpcPort);
  const controller = new AbortController();
  const context = withAbortSignal(controller.signal, ctx);
  const stop = () => controller.abort();
  process.on("message", (m: { kind?: string }) => { if (m?.kind === "shutdown") stop(); });
  process.once("disconnect", stop);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const stopped = new Promise<void>(done => controller.signal.addEventListener("abort", () => done()));
  const lock = await processLock(start.dataDir + "/sessions/" + start.id, context);
  try {
    let host: ReturnType<typeof createHost<Principal>> | undefined;
    const runtime = await openSessionWorker(start, context, { getHost: () => host });
    try {
      host = createHost<Principal>({ address: SessionKind({ id: start.id }),
        principal: { kind: "worker", session: start.id }, compression: nodeCompression, onError() {} });
      try {
        const sent = await host.load([{ name: "rph.worker", facet: runtime.facet }], context);
        if (sent.failed.length) throw sent.failed[0].error;
        host.connect(parent, { principal: { kind: "server" }, trusted: true }, context);
        runtime.resume();
        let last: boolean | undefined;
        async function activity() {
          const { references, jobs, calls, lingering } = host!.activity.value;
          const idle = references + jobs + calls + lingering + runtime.busy.value.tasks === 0;
          if (last !== idle && process.connected) process.send!({ kind: "idle", idle }, () => {});
          last = idle;
        }
        for (const source of [host.activity, runtime.busy]) (await source.watch(context)).start(activity);
        await activity();
        await stopped;
      } finally { await host.close(ctx); }
    } finally { await runtime.close(ctx); }
  } finally { await lock.release(); }
}

if (process.argv[2] === "--discover") {
  await discoverChild(process.argv[3]);
  process.disconnect!();
} else {
  await run(JSON.parse(process.env.RPH_START!));
  process.exit(0);
}
