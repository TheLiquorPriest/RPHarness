// PLAN §2.1. Chord workerMain takes the lock, loads plugins and combines host
// activity with the Pi task graph before declaring this process idle.
import * as chord from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { workerMain } from "@earendil-works/chord/workers/child";
import * as contracts from "rp-harness/contracts";
import { openSessionWorker } from "./session-runtime.ts";
import type { Start } from "./supervisor.ts";

workerMain(async ({ address, start, parent, plugins, onClose }, ctx) => {
  const info = start as unknown as Start;
  let host: chord.Host<chord.Principal> | undefined;
  const runtime = await openSessionWorker(info, ctx, { getHost: () => host });
  onClose(runtime.close);
  host = chord.createHost<chord.Principal>({ address, principal: { kind: "worker", session: info.id },
    compression: nodeCompression, onError() {} });
  onClose(context => host!.close(context));
  host.connect(parent, { principal: { kind: "server" }, trusted: true }, ctx);
  await plugins.load(host, { kind: "worker", core: [{ name: "rph.worker", facet: runtime.facet }] }, ctx);
  runtime.resume();
  return { busy: runtime.busy };
}, {
  hostPackages: { "@earendil-works/chord": chord, "rp-harness/contracts": contracts },
  redact: () => ({ code: "internal", message: "session_worker_failed" }),
  onError() {},
});
