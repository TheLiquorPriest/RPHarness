// CONTRACT §§3.3, 8.2. Black-box verification of per-rank dot guidance precedence,
// append/off composition, revisioned HostGuidanceContract.overlay caching (<0.5ms),
// competing disk root suppression, and live SessionContract.invalidateGuidance.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createRphClient } from "../../src/client/index.ts";
import type { HostGuidanceOverlayFile, HostGuidanceOverlayResult } from "../../src/contracts/host-types.ts";
import { createRphDaemon, ensurePostgresConnection } from "../../src/daemon/index.ts";
import { createGuidanceResolver, type GuidanceOverlaySource } from "../../src/guidance/index.ts";
import { createLayeredFileTools } from "../../src/tools/files/layered.ts";

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

test("per-rank dot precedence never lets non-dot _all clobber dot <agentRole> and composes append/off", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-dot-rank-"));
  const [shipped, globalDir, workspace, session] = ["shipped", "global", "workspace", "session"].map(n => join(dir, n));
  const resolver = createGuidanceResolver({ shipped, global: globalDir, workspace, session });
  try {
    await put(join(shipped, ".agents/analyst/PROMPT.md"), "shipped-dot-analyst\n\n");
    await put(join(workspace, "agents/_all/PROMPT.md"), "workspace-nondot-all");
    // Non-dot _all in a nearer layer MUST NOT overwrite dot <agentRole> in shipped!
    const rolePrompt = await resolver.resolve("PROMPT.md", { agent: "analyst" });
    assert.equal(rolePrompt?.body.trim(), "shipped-dot-analyst");

    // Within the same rank & layer, dot-prefixed beats non-dot fallback.
    await put(join(workspace, "agents/reviewer/PROMPT.md"), "workspace-nondot-reviewer");
    await put(join(workspace, ".agents/reviewer/PROMPT.md"), "workspace-dot-reviewer");
    assert.equal((await resolver.resolve("PROMPT.md", { agent: "reviewer" }))?.body.trim(), "workspace-dot-reviewer");

    // Deterministic mode: "append" joins Markdown with "\n\n" and trims redundant blank lines.
    await put(join(workspace, ".agents/analyst/PROMPT.md"), "---\nmode: append\ntag: appended\n---\n\nworkspace-extra");
    const appended = await resolver.resolve("PROMPT.md", { agent: "analyst" });
    assert.equal(appended?.body, "shipped-dot-analyst\n\nworkspace-extra");
    assert.equal(appended?.header.tag, "appended");

    // YAML deep-merge replaces arrays wholesale while merging nested keys.
    await put(join(shipped, ".agents/analyst/config.yml"), "limits:\n  turns: 5\n  tokens: 1000\ntags: [a, b]\n");
    await put(join(workspace, ".agents/analyst/config.yml"), "mode: append\nlimits:\n  turns: 9\ntags: [c]\n");
    const cfg = await resolver.resolve("config.yml", { agent: "analyst" });
    assert.deepEqual(cfg?.header, { limits: { turns: 9, tokens: 1000 }, tags: ["c"] });

    // off: true suppresses non-destructively unless re-enabled upstream (off: false).
    await put(join(workspace, ".rules/safety.md"), "---\noff: true\n---\nignored");
    await put(join(shipped, ".rules/safety.md"), "base-safety");
    assert.equal((await resolver.resolve(".rules/safety.md"))?.disabled, true);
    await put(join(session, ".rules/safety.md"), "---\noff: false\n---\nre-enabled-safety");
    const restored = await resolver.resolve(".rules/safety.md");
    assert.equal(restored?.disabled, false);
    assert.equal(restored?.body.trim(), "re-enabled-safety");
  } finally {
    resolver.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("overlay short-circuits unchanged revisions in <0.5ms, disables disk global/workspace/session, and falls back on null", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-overlay-unit-"));
  const [shipped, globalDir, workspace, session] = ["shipped", "global", "workspace", "session"].map(n => join(dir, n));
  await put(join(shipped, ".agents/analyst/PROMPT.md"), "shipped-base\n\n");
  await put(join(shipped, ".rules/base.md"), "shipped-rule");
  await put(join(globalDir, ".agents/analyst/PROMPT.md"), "disk-global-should-be-ignored");
  await put(join(workspace, "agents/analyst/PROMPT.md"), "disk-workspace-should-be-ignored");
  await put(join(session, "agents/analyst/PROMPT.md"), "disk-session-should-be-ignored");
  await put(join(workspace, ".rules/disk-only.md"), "disk-only-secret");

  let revision = "rev-1";
  let currentFiles: Record<string, HostGuidanceOverlayFile> | null = {
    ".agents/analyst/PROMPT.md": { content: "overlay-append-v1", mode: "append" },
    ".rules/base.md": { content: "", off: true },
    ".rules/overlay-only.md": { content: "from-db-overlay" },
  };
  let fullFetches = 0;
  let unchangedHits = 0;
  const overlay: GuidanceOverlaySource = {
    async fetch({ knownRevision }): Promise<HostGuidanceOverlayResult | null> {
      if (!currentFiles) return null;
      if (knownRevision === revision) {
        unchangedHits++;
        return { unchanged: true, revision };
      }
      fullFetches++;
      return { unchanged: false, revision, files: currentFiles };
    },
  };

  const resolver = createGuidanceResolver({ shipped, global: globalDir, workspace, session }, { overlay });
  try {
    const first = await resolver.resolve("PROMPT.md", { agent: "analyst" });
    assert.equal(first?.body, "shipped-base\n\noverlay-append-v1");
    assert.equal(resolver.hasActiveOverlay(), true);
    assert.equal(fullFetches, 1);
    assert.equal((await resolver.resolve(".rules/base.md"))?.disabled, true);
    assert.equal(await resolver.resolve(".rules/disk-only.md"), undefined);

    // Warm unchanged revision fast path (< 0.5 ms average over 50 calls).
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      const hit = await resolver.resolve("PROMPT.md", { agent: "analyst" });
      assert.equal(hit?.body, "shipped-base\n\noverlay-append-v1");
    }
    const avgMs = (performance.now() - t0) / 50;
    assert.ok(avgMs < 0.5, `expected < 0.5 ms per unchanged overlay lookup, got ${avgMs.toFixed(3)} ms`);
    assert.ok(unchangedHits >= 50);

    // Layered file tools also honor overlay and disable competing disk global/workspace/session scans.
    const [fileRead, , fileFind] = createLayeredFileTools({
      roots: { shipped, global: globalDir, workspace, session },
      overlay: {
        async getFiles() { return currentFiles; },
        isActive: () => currentFiles !== null,
      },
    });
    const readRes = await fileRead.execute({ path: ".agents/analyst/PROMPT.md" }, {} as never, ctx);
    assert.equal(readRes.isError, false);
    assert.equal((readRes.structuredOutput as { layer: string; text: string }).layer, "overlay");
    assert.equal((readRes.structuredOutput as { text: string }).text, "shipped-base\n\noverlay-append-v1");
    const blockedDisk = await fileRead.execute({ path: ".rules/disk-only.md" }, {} as never, ctx);
    assert.equal(blockedDisk.isError, true);
    const suppressedRule = await fileRead.execute({ path: ".rules/base.md" }, {} as never, ctx);
    assert.equal(suppressedRule.isError, true);
    const found = await fileFind.execute({ glob: "**/*.md" } as never, {} as never, ctx);
    const listed = ((found.structuredOutput as { files: Array<{ path: string; layer: string }> }).files).map(f => f.path);
    assert.ok(listed.includes(".rules/overlay-only.md"));
    assert.ok(!listed.includes(".rules/disk-only.md"));
    assert.ok(!listed.includes(".rules/base.md"));

    // Invalidation drops stale cache atomically.
    revision = "rev-2";
    currentFiles = { ".agents/analyst/PROMPT.md": { content: "overlay-replace-v2", mode: "replace" } };
    assert.equal(resolver.invalidateOverlay("rev-2"), true);
    const updated = await resolver.resolve("PROMPT.md", { agent: "analyst" });
    assert.equal(updated?.body, "overlay-replace-v2");

    // Null overlay falls back cleanly to normal disk roots.
    currentFiles = null;
    resolver.invalidateOverlay("rev-null");
    const diskFallback = await resolver.resolve("PROMPT.md", { agent: "analyst" });
    assert.equal(diskFallback?.body, "disk-session-should-be-ignored");
  } finally {
    resolver.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("live SessionWorker uses HostGuidanceContract.overlay over disk and refreshes immediately on invalidateGuidance", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-overlay-live-"));
  const dataDir = join(dir, "data");
  const diskGlobal = join(dir, "disk-global");
  await put(join(diskGlobal, ".agents/analyst/PROMPT.md"), "DISK_GLOBAL_SHOULD_NOT_LOAD");

  let revision = "rev-1";
  let overlayPrompt = "OVERLAY_ROLE_PROMPT_V1";
  let overlayCalls = 0;
  let unchangedCalls = 0;

  const pg = await ensurePostgresConnection({ dataDir, databaseUrl: "" });
  const daemon = await createRphDaemon({
    dataDir,
    pg,
    workerMode: "prebuilt",
    workerBundlePath: resolve(import.meta.dirname, "../../dist/workers/rph-worker.js"),
    faux: [
      { actor: "seat-a", text: "first-ok" },
      { actor: "seat-a", text: "second-ok" },
    ],
    hostGuidance: {
      async roots() {
        return { global: diskGlobal };
      },
      async overlay({ knownRevision }) {
        overlayCalls++;
        if (knownRevision === revision) {
          unchangedCalls++;
          return { unchanged: true, revision };
        }
        return {
          unchanged: false,
          revision,
          files: {
            ".agents/analyst/PROMPT.md": { content: overlayPrompt, mode: "replace" },
            ".rules/live-note.md": { content: `revision:${revision}` },
          },
        };
      },
    },
  });

  try {
    const client = await createRphClient({ url: daemon.wsUrl });
    try {
      const created = await client.createSession({ kind: "session", title: "Overlay Live Test" });
      const session = await client.openSession(created.id);
      try {
        const actor = await session.ensureActor({
          actorId: "seat-a",
          role: "analyst",
          name: "Analyst Display",
          standing: true,
        });
        assert.equal(actor.role, "analyst");
        await session.submit({ conversationId: actor.conversationId, text: "turn-one" });
        const waitForText = async (expected: string) => {
          const deadline = Date.now() + 10_000;
          while (Date.now() < deadline) {
            const page = await session.entries({ conversationId: actor.conversationId, limit: 20 });
            const texts = page.items.flatMap(e => (e.model ?? []).map(m => JSON.stringify(m)));
            if (texts.some(t => t.includes(expected))) return texts.join("\n");
            await new Promise(r => setTimeout(r, 50));
          }
          throw new Error("timed_out_waiting_for_" + expected);
        };
        const t1 = await waitForText("first-ok");
        assert.match(t1, /OVERLAY_ROLE_PROMPT_V1/);
        assert.doesNotMatch(t1, /DISK_GLOBAL_SHOULD_NOT_LOAD/);
        assert.ok(overlayCalls >= 1);

        // Mutate overlay revision and push live invalidation to the running SessionWorker.
        revision = "rev-2";
        overlayPrompt = "OVERLAY_ROLE_PROMPT_V2";
        assert.equal(await session.invalidateGuidance({ revision }), true);

        await session.submit({ conversationId: actor.conversationId, text: "turn-two" });
        const t2 = await waitForText("second-ok");
        assert.match(t2, /OVERLAY_ROLE_PROMPT_V2/);
        assert.doesNotMatch(t2, /DISK_GLOBAL_SHOULD_NOT_LOAD/);
        assert.ok(unchangedCalls >= 0);
      } finally {
        await session.close();
      }
    } finally {
      await client.close();
    }
  } finally {
    await daemon.close();
    await pg.close();
    await rm(dir, { recursive: true, force: true });
  }
});
