// PLAN §§1,2.1. Invented 8 KiB room posts drive 120 Pi commits in the isolated
// worker. Six native forks run in parallel over Chord, then SIGKILL tests recovery.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createHost, webSocketLink, type Principal } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { CatalogContract, SessionContract, RoomContract } from "rp-harness/contracts";
import { createRphDaemon } from "../../src/daemon/index.ts";

const runtime = process.versions.bun ? "bun" : "node";
const fixture = fileURLToPath(new URL("./worker-fixture.ts", import.meta.url));
async function bundle(file: string, out: string) {
  execFileSync("bun", ["build", file, "--target=" + runtime, "--outfile", out]);
  const source = await readFile(out, "utf8");
  assert.ok(!source.includes("esbuild/lib/main"));
  for (const match of source.matchAll(/^import .*?from "(.+?)";$/gm)) assert.ok(isBuiltin(match[1]), match[1]);
}

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10000;
  while (!await check()) {
    if (Date.now() > end) throw new Error("condition_timeout: " + check);
    await delay(5);
  }
}

function gone(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (err) { assert.equal((err as NodeJS.ErrnoException).code, "ESRCH"); return true; }
}

async function monitor(url: string, workload: () => Promise<void>) {
  const samples: number[] = [];
  let done = false;
  const polling = (async () => {
    do {
      const start = performance.now();
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).ok, true);
      samples.push(performance.now() - start);
    } while (!done);
  })();
  try { await workload(); }
  finally { done = true; await polling; }
  assert.ok(samples.length > 1);
  samples.sort((a, b) => a - b);
  return {
    n: samples.length,
    p95: Number(samples[Math.ceil(samples.length * 0.95) - 1].toFixed(3)),
    p99: Number(samples[Math.ceil(samples.length * 0.99) - 1].toFixed(3)),
  };
}

for (const workerMode of ["plugins", "prebuilt"] as const) {
  test(workerMode + " isolates commits, forks, process group death and retry", { timeout: 20_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "isolated-"));
    const children = new Map<number, number>();
    async function child(pid: number) {
      const grandchild = Number(await readFile(join(tmpdir(), "w2-child-" + pid), "utf8"));
      assert.ok(grandchild > 1);
      children.set(pid, grandchild);
      assert.ok(!gone(grandchild));
      return grandchild;
    }
    try {
      const workerBundlePath = join(dir, "prebuilt-worker.mjs");
      const server = join(dir, "prebuilt-server.mjs");
      let open = createRphDaemon;
      if (workerMode === "prebuilt") {
        await bundle(fixture, workerBundlePath);
        await bundle(fileURLToPath(new URL("../../src/daemon/index.ts", import.meta.url)), server);
        open = (await import(server)).createRphDaemon;
      }
      const daemon = await open({ dataDir: join(dir, "store"), workerMode, faux: true,
        idleMs: 100, workerEntry: fixture, workerBundlePath: workerMode === "prebuilt" ? workerBundlePath : undefined,
      });
      const client = createHost<Principal>({ compression: nodeCompression, readyTimeout: 10000, onError() {} });
      try {
        const url = daemon.url + "/api/v2/health";
        await client.load([], ctx);
        client.connect(webSocketLink(new WebSocket(daemon.wsUrl)), { principal: { kind: "server" } }, ctx);
        const catalog = await client.get(CatalogContract, {}, ctx);
        const { id } = await catalog.createSession({}, ctx);
        const ref = await client.get(SessionContract, { id }, ctx);
        const room = await client.get(RoomContract, { id, roomId: "lake" }, ctx);
        const pid = ref.pid.value;
        const grandchild = await child(pid);
        await ref.submit({ text: "begin" }, ctx);
        await until(() => ref.view.value.entries.at(-1)?.kind === "pi.assistant");
        const entryId = ref.view.value.entries.at(-1)!.id;
        await room.addMember({ actorId: "lead" }, ctx);
        assert.equal(daemon.status().workers[id].pid, pid);
        await (await fetch(url)).json();
        const storm = await monitor(url, async () => {
          const text = "x".repeat(8192);
          for (let i = 1; i <= 120; i++)
            assert.equal((await room.postMessage({ actorId: "lead", text }, ctx)).id, i);
          const forks = await Promise.all(Array.from({ length: 6 }, () => ref.fork({ entryId }, ctx)));
          assert.equal(new Set(forks.map(f => f.conversationId)).size, 6);
          await Promise.all(forks.map(async fork => {
            await ref.submit({ ...fork, text: "next" }, ctx);
            await until(async () => {
              const last = (await ref.entries({ ...fork, limit: 1 }, ctx)).items[0];
              return last?.kind === "pi.assistant" && last.id > entryId;
            });
          }));
        });
        let replacement = 0;
        const crash = await monitor(url, async () => {
          process.kill(pid, "SIGKILL");
          await until(() => daemon.status().workers[id]?.status === "failed");
          await until(() => gone(grandchild));
          assert.equal(await catalog.retryWorker({ id }, ctx), true);
          await until(() => ref.pid.value !== pid && ref.pid.value > 1);
          replacement = (await ref.ping({}, ctx)).pid;
          assert.notEqual(replacement, pid);
          await child(replacement);
          assert.equal((await room.listMessages({ limit: 1 }, ctx))[0].id, 120);
        });
        console.log(JSON.stringify({ runtime, workerMode, storm, crash, pid, replacement }));
        if (runtime === "bun") {
          assert.ok(storm.p95 < 5 && storm.p99 < 25, JSON.stringify(storm));
          assert.ok(crash.p95 < 5 && crash.p99 < 25, JSON.stringify(crash));
        }
        await delay(130);
        assert.equal((await ref.ping({}, ctx)).pid, replacement);
        room.release();
        ref.release();
        if (workerMode === "prebuilt") await until(() => gone(replacement));
        catalog.release();
      } finally {
        await client.close(ctx);
        await daemon.close();
      }
      for (const [pid, grandchild] of children) {
        assert.ok(gone(pid));
        await until(() => gone(grandchild));
      }
    } finally {
      for (const [pid, grandchild] of children) {
        if (!gone(grandchild)) process.kill(grandchild, "SIGKILL");
        await rm(join(tmpdir(), "w2-child-" + pid), { force: true });
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
}
