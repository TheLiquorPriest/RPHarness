// PLAN §3. Invented actors and Pi's scripted provider on a private SQLite seat.
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createCoreSessionExtensions, type CoreDependencies } from "../../src/core/index.ts";
export { ctx };

export async function until(predicate: () => Promise<boolean>) {
  const end = Date.now() + 3000;
  while (!await predicate()) {
    if (Date.now() >= end) throw new Error("condition_timeout");
    await delay(5);
  }
}
export async function seat(deps: CoreDependencies = {}) {
  const dir = await mkdtemp(join(tmpdir(), "actors-"));
  const faux = fauxProvider({ provider: "studio", models: [{ id: "ink" }, { id: "pen" }], tokensPerSecond: 100000 });
  const core = createCoreSessionExtensions(deps);
  core.models.setProvider(faux.provider);
  async function open() {
    const harness = await Harness.open(await openNodeSqliteStorage(join(dir, "session.sqlite")),
      { ...core.options, onReport: report => console.error(report) }, ctx);
    const root = await harness.root(ctx, { agent: { model: { provider: "studio", modelId: "ink" } } });
    const session = await core.bind(harness, root, ctx);
    harness.resume();
    return session;
  }
  let session = await open();
  return { ...session, faux, core,
    async reopen() { await session.harness.close(ctx); session = await open(); return session; },
    async close() {
      await session.harness.close(ctx);
      core.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
