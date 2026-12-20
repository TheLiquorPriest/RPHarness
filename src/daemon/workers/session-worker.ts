// CONTRACT §8.3. Attach Chord before Pi Durable opens storage so actor
// model hydration and guidance reads can reach the host during startup.
import * as chord from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { workerMain } from "@earendil-works/chord/workers/child";
import * as contracts from "rp-harness/contracts";
import { openSessionWorker } from "./session-runtime.ts";
import type { Start } from "./supervisor.ts";

workerMain(async ({ address, start, parent, plugins, onClose }, ctx) => {
  const info = start as unknown as Start;
  const host = chord.createHost<chord.Principal>({ address, principal: { kind: "worker", session: info.id },
    compression: nodeCompression, onError() {} });
  onClose(context => host.close(context));
  host.connect(parent, { principal: { kind: "server" }, trusted: true }, ctx);
  const runtime = await openSessionWorker(info, ctx, { getHost: () => host });
  onClose(runtime.close);
  await plugins.load(host, { kind: "worker", core: [{ name: "rph.worker", facet: runtime.facet }] }, ctx);
  await runtime.readyGuidance(ctx);
  runtime.resume();
  return { busy: runtime.busy };
}, {
  hostPackages: { "@earendil-works/chord": chord, "rp-harness/contracts": contracts },
  redact: () => ({ code: "internal", message: "session_worker_failed" }),
  onError() {},
});
